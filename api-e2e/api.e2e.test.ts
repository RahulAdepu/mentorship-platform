/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from the wire */
/**
 * End-to-end API suite against the real Worker (wrangler dev, local D1) with real sign-ins
 * through the local mail sink. Start it with api-e2e/run.ps1 (fresh database each run).
 *
 * The tests in this file share state and run in order: the founder bootstraps, invites the
 * team and candidates, everyone signs in, and each section builds on the previous one.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  BASE,
  Client,
  SHAPES,
  emailsTo,
  expectError,
  expectShape,
  lastSeq,
  localSql,
  nonSaturday,
  okData,
  saturday,
  setSinkFailure,
  signIn,
  todayIst,
  triggerCron,
  waitForEmails,
  waitForOtp,
  type Role,
} from './helpers';

const FOUNDER = 'founder@e2e.test';
const COFOUNDER = 'cofounder@e2e.test';
const INTERVIEWER = 'interviewer@e2e.test';
const INTERVIEWER2 = 'interviewer2@e2e.test';
const CANDIDATES = ['cand1@e2e.test', 'cand2@e2e.test', 'cand3@e2e.test', 'cand4@e2e.test', 'cand5@e2e.test'];
const SUSPENDEE = 'suspendee@e2e.test';
const OTPCAP = 'otpcap@e2e.test';
const STRANGER = 'stranger@e2e.test';

const S1 = saturday(2);
const S2 = saturday(3);
const S3 = saturday(4);
const PAST = saturday(-1);

// Shared state, filled in as the story unfolds.
let founder: Client;
let cofounder: Client;
let interviewer: Client;
let interviewer2: Client;
const cand: Client[] = [];
const ids: Record<string, string> = {};
let slotsS1: any[] = [];

const isOtpMail = (subject: string) => /verification code/i.test(subject);

describe('health', () => {
  it('reports the d1 backend', async () => {
    const res = await new Client().get('/health');
    const data = okData(res);
    expectShape(data, SHAPES.health, 'HealthDTO');
    expect(data.status).toBe('ok');
    expect(data.mode).toBe('d1');
    expect(data.environment).toBe('development');
  });
});

describe('auth', () => {
  it('bootstraps the FOUNDER_EMAIL account on first OTP request and signs it in', async () => {
    const c = new Client('founder');
    const before = await lastSeq(FOUNDER);
    const req = okData(await c.post('/auth/request-otp', { email: FOUNDER }));
    expect(req).toEqual({ sent: true, expiresInSeconds: 600 });
    const mails = (await emailsTo(FOUNDER)).filter((m) => m.seq > before);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.auth).toBe('Bearer test-key');
    const code = await waitForOtp(FOUNDER, before);

    const res = await c.post('/auth/verify-otp', { email: 'Founder@E2E.test ', code, timezone: 'Asia/Kolkata' });
    const session = okData(res);
    expectShape(session, SHAPES.session, 'SessionDTO');
    expectShape(session.user, SHAPES.user, 'UserDTO');
    expect(session.user).toMatchObject({ email: FOUNDER, role: 'FOUNDER', status: 'ACTIVE', emailVerified: true });
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/session=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(c.cookie).toBeTruthy();
    c.user = session.user;
    founder = c;
    ids.founder = session.user.id;
  });

  it('returns the session user from GET /auth/session', async () => {
    const user = okData(await founder.get('/auth/session'));
    expectShape(user, SHAPES.user, 'UserDTO');
    expect(user.id).toBe(ids.founder);
  });

  it('refuses unknown emails (invite-only) without revealing it', async () => {
    const c = new Client('stranger');
    const before = await lastSeq(STRANGER);
    expect(okData(await c.post('/auth/request-otp', { email: STRANGER }))).toEqual({
      sent: true,
      expiresInSeconds: 600,
    });
    expect((await emailsTo(STRANGER)).filter((m) => m.seq > before)).toHaveLength(0);
    expectError(await c.post('/auth/verify-otp', { email: STRANGER, code: '123456', timezone: 'UTC' }), 401);
  });

  it('rejects mutations without a matching Origin (CSRF)', async () => {
    const c = new Client();
    expectError(await c.post('/auth/request-otp', { email: FOUNDER }, { origin: null }), 403, 'CSRF_REJECTED');
    expectError(await c.post('/auth/request-otp', { email: FOUNDER }, { origin: 'https://evil.example' }), 403);
  });

  it('validates OTP inputs', async () => {
    const c = new Client();
    expectError(await c.post('/auth/request-otp', { email: 'not-an-email' }), 400, 'VALIDATION_ERROR');
    expectError(await c.post('/auth/request-otp', undefined, { rawBody: '{oops' }), 400);
    expectError(await c.post('/auth/verify-otp', { email: FOUNDER, code: '12ab' }), 400, 'VALIDATION_ERROR');
  });

  it('rate-limits sign-in endpoints to 10 requests per minute per client', async () => {
    const c = new Client('flood');
    for (let i = 0; i < 10; i++) {
      expect((await c.post('/auth/request-otp', { email: 'invalid' })).status).toBe(400);
    }
    expectError(await c.post('/auth/request-otp', { email: 'invalid' }), 429, 'RATE_LIMITED');
    // Another client (another IP) is unaffected.
    expect((await new Client().post('/auth/request-otp', { email: 'invalid' })).status).toBe(400);
  });

  it('requires a session for /api/*', async () => {
    const c = new Client();
    expectError(await c.get('/api/settings'), 401, 'UNAUTHORIZED');
    expectError(await c.get('/auth/session'), 401);
  });

  it('lets the founder invite the team and candidates', async () => {
    const invites: Array<[string, string, Role]> = [
      [COFOUNDER, 'Co Founder', 'CO_FOUNDER'],
      [INTERVIEWER, 'Ivy Interviewer', 'INTERVIEWER'],
      [INTERVIEWER2, 'Ian Interviewer', 'INTERVIEWER'],
      ...CANDIDATES.map((e, i) => [e, `Candidate ${i + 1}`, 'CANDIDATE'] as [string, string, Role]),
      [SUSPENDEE, 'Sus Pendee', 'CANDIDATE'],
      [OTPCAP, 'Otp Cap', 'CANDIDATE'],
    ];
    for (const [email, fullName, role] of invites) {
      const user = okData(await founder.post('/api/users/invite', { email, fullName, role }), 201);
      expectShape(user, SHAPES.user, 'UserDTO');
      expect(user).toMatchObject({ email, role, status: 'INVITED', emailVerified: false, lastLoginAt: null });
      ids[email] = user.id;
    }
  });

  it('signs every invited user in through the mail sink', async () => {
    cofounder = await signIn(COFOUNDER);
    interviewer = await signIn(INTERVIEWER, 'Europe/London');
    interviewer2 = await signIn(INTERVIEWER2);
    for (const email of CANDIDATES) cand.push(await signIn(email));
    expect(cofounder.user).toMatchObject({ role: 'CO_FOUNDER', status: 'ACTIVE' });
    expect(interviewer.user).toMatchObject({ role: 'INTERVIEWER', status: 'ACTIVE' });
    expect(cand[0]!.user).toMatchObject({ role: 'CANDIDATE', status: 'ACTIVE', emailVerified: true });
  });

  it('rejects a wrong code, caps attempts at 5, then accepts a fresh code', async () => {
    const c = new Client('otpcap');
    const before = await lastSeq(OTPCAP);
    okData(await c.post('/auth/request-otp', { email: OTPCAP }));
    const code = await waitForOtp(OTPCAP, before);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      expectError(await c.post('/auth/verify-otp', { email: OTPCAP, code: wrong, timezone: 'UTC' }), 401);
    }
    // Sixth attempt is refused even with the right code.
    expectError(await c.post('/auth/verify-otp', { email: OTPCAP, code, timezone: 'UTC' }), 429, 'RATE_LIMITED');

    const before2 = await lastSeq(OTPCAP);
    okData(await c.post('/auth/request-otp', { email: OTPCAP }));
    const code2 = await waitForOtp(OTPCAP, before2);
    okData(await c.post('/auth/verify-otp', { email: OTPCAP, code: code2, timezone: 'UTC' }));
  });

  it('refuses to reuse a consumed code', async () => {
    const c = new Client('reuse');
    const before = await lastSeq(OTPCAP);
    okData(await c.post('/auth/request-otp', { email: OTPCAP }));
    const code = await waitForOtp(OTPCAP, before);
    okData(await c.post('/auth/verify-otp', { email: OTPCAP, code, timezone: 'UTC' }));
    expectError(await new Client().post('/auth/verify-otp', { email: OTPCAP, code, timezone: 'UTC' }), 401);
  });

  it('retires older outstanding codes once a newer one signs in', async () => {
    const email = CANDIDATES[2]!;
    const c = new Client('older-code');
    const s0 = await lastSeq(email);
    okData(await c.post('/auth/request-otp', { email }));
    const older = await waitForOtp(email, s0);
    const s1 = await lastSeq(email);
    okData(await c.post('/auth/request-otp', { email }));
    const newer = await waitForOtp(email, s1);
    expectError(await c.post('/auth/verify-otp', { email, code: older, timezone: 'UTC' }), 401);
    okData(await c.post('/auth/verify-otp', { email, code: newer, timezone: 'UTC' }));
    if (older !== newer) {
      expectError(await new Client().post('/auth/verify-otp', { email, code: older, timezone: 'UTC' }), 401);
    }
  });

  it('limits OTP requests to 3 per 5 minutes per email', async () => {
    // otpcap has made 3 requests above; a fourth is refused.
    expectError(await new Client().post('/auth/request-otp', { email: OTPCAP }), 429, 'RATE_LIMITED');
  });

  it('logs out: the session is revoked server-side, other sessions survive', async () => {
    const second = await signIn(CANDIDATES[4]!);
    expect(okData(await second.get('/auth/session')).email).toBe(CANDIDATES[4]);
    const cookie = second.cookie;
    expect(okData(await second.post('/auth/logout'))).toEqual({ revoked: true });
    expect(second.cookie).toBeNull();
    const replay = new Client();
    replay.cookie = cookie;
    expectError(await replay.get('/auth/session'), 401);
    expectError(await replay.get('/api/settings'), 401);
    okData(await cand[4]!.get('/auth/session'));
  });

  it('locks a suspended user out immediately and silently refuses new codes', async () => {
    const sus = await signIn(SUSPENDEE);
    okData(await sus.get('/api/settings'));
    const updated = okData(await founder.patch(`/api/users/${ids[SUSPENDEE]}/status`, { status: 'SUSPENDED' }));
    expect(updated.status).toBe('SUSPENDED');
    expectError(await sus.get('/api/settings'), 401);
    expectError(await sus.get('/auth/session'), 401);

    const before = await lastSeq(SUSPENDEE);
    okData(await new Client().post('/auth/request-otp', { email: SUSPENDEE }));
    expect((await emailsTo(SUSPENDEE)).filter((m) => m.seq > before)).toHaveLength(0);

    // Reactivate: can sign in again.
    okData(await founder.patch(`/api/users/${ids[SUSPENDEE]}/status`, { status: 'ACTIVE' }));
    const again = await signIn(SUSPENDEE);
    expect(again.user.status).toBe('ACTIVE');
  });
});

describe('users', () => {
  it('lists users with filters (admin)', async () => {
    const all = okData(await founder.get('/api/users'));
    expect(all.length).toBe(11);
    for (const u of all) expectShape(u, SHAPES.user, 'UserDTO');
    const candidates = okData(await cofounder.get('/api/users?role=CANDIDATE'));
    expect(candidates.every((u: any) => u.role === 'CANDIDATE')).toBe(true);
    const search = okData(await founder.get('/api/users?search=IVY'));
    expect(search.map((u: any) => u.email)).toEqual([INTERVIEWER]);
    const suspended = okData(await founder.get('/api/users?status=SUSPENDED'));
    expect(suspended).toHaveLength(0);
  });

  it('validates invites', async () => {
    expectError(await founder.post('/api/users/invite', { email: 'bad', fullName: 'X Y', role: 'CANDIDATE' }), 400);
    expectError(await founder.post('/api/users/invite', { email: 'a@b.co', fullName: 'X Y', role: 'GOD' }), 400);
    expectError(
      await founder.post('/api/users/invite', {
        email: 'tz@e2e.test',
        fullName: 'Tz',
        role: 'CANDIDATE',
        timezone: 'Mars/Base',
      }),
      400,
    );
    expectError(
      await founder.post('/api/users/invite', { email: CANDIDATES[0], fullName: 'Dup', role: 'CANDIDATE' }),
      409,
      'CONFLICT',
    );
    expectError(
      await cofounder.post('/api/users/invite', { email: 'f2@e2e.test', fullName: 'Second Founder', role: 'FOUNDER' }),
      403,
    );
  });

  it('manages invites: case-insensitive duplicates, bulk, resend, edit, search, detail, revoke', async () => {
    // Any case of an existing address is a 409 that names the account.
    const dup = await founder.post('/api/users/invite', {
      email: CANDIDATES[0]!.toUpperCase(),
      fullName: 'Dup',
      role: 'CANDIDATE',
    });
    expectError(dup, 409, 'CONFLICT');
    expect(dup.body.error.message).toBe(`${CANDIDATES[0]} already has an account (active Candidate).`);
    // Shared name rules reach the real Worker.
    expectError(
      await founder.post('/api/users/invite', { email: 'zw@e2e.test', fullName: 'Ad\u200Bmin', role: 'CANDIDATE' }),
      400,
    );

    const bulk = okData(
      await founder.post('/api/users/invite/bulk', {
        role: 'CANDIDATE',
        invites: [
          { fullName: 'José Ñúñez', email: 'Mgmt.Jose@E2E.test' },
          { fullName: '李小龙', email: 'mgmt-li@e2e.test' },
          { fullName: '<b>', email: 'mgmt-bad@e2e.test' },
          { fullName: 'Taken', email: CANDIDATES[1] },
        ],
      }),
    );
    expect(bulk.results.map((r: any) => r.outcome)).toEqual(['INVITED', 'INVITED', 'INVALID', 'EXISTS']);
    const [jose, li] = bulk.results as Array<{ userId: string; email: string }>;
    expect(jose!.email).toBe('mgmt.jose@e2e.test');

    // Re-inviting a pending address re-sends, but not twice within a minute.
    expectError(
      await founder.post('/api/users/invite', { email: 'MGMT-LI@e2e.test', fullName: 'Li', role: 'CANDIDATE' }),
      429,
      'RATE_LIMITED',
    );

    const edited = okData(
      await founder.patch(`/api/users/${li!.userId}/details`, {
        fullName: '  Bruce   Lee ',
        email: 'mgmt-bruce@e2e.test',
      }),
    );
    expect(edited).toMatchObject({ fullName: 'Bruce Lee', email: 'mgmt-bruce@e2e.test', status: 'INVITED' });
    expectError(await founder.patch(`/api/users/${li!.userId}/details`, { email: CANDIDATES[2] }), 409, 'CONFLICT');

    const page = okData(await founder.get('/api/users/search?search=mgmt&sort=name&pageSize=10'));
    expect(page.items.map((u: any) => u.email)).toEqual(['mgmt-bruce@e2e.test', 'mgmt.jose@e2e.test']);
    expect(page.total).toBe(2);
    expect(page.counts.total).toBeGreaterThanOrEqual(page.total);
    expect(page.counts.byStatus.INVITED).toBeGreaterThanOrEqual(2);

    const detail = okData(await founder.get(`/api/users/${li!.userId}/detail`));
    expect(detail.stats).toEqual({ bookingsTotal: 0, upcomingBookings: 0, evaluations: 0 });
    expect(detail.audit.map((a: any) => a.action)).toEqual(
      expect.arrayContaining(['users.invite', 'users.updateDetails']),
    );

    // Active accounts are never hard-deleted; pending invites can be revoked.
    expectError(await founder.del(`/api/users/${ids[CANDIDATES[0]!]}`), 409, 'CONFLICT');
    for (const id of [jose!.userId, li!.userId]) {
      expect(okData(await founder.del(`/api/users/${id}`))).toEqual({ id, removed: true });
    }
    expect(okData(await founder.get('/api/users/search?search=mgmt')).total).toBe(0);
  });

  it('changes roles with founder protections', async () => {
    const id = ids[INTERVIEWER2]!;
    expect(okData(await founder.patch(`/api/users/${id}/role`, { role: 'CANDIDATE' })).role).toBe('CANDIDATE');
    expect(okData(await cofounder.patch(`/api/users/${id}/role`, { role: 'INTERVIEWER' })).role).toBe('INTERVIEWER');
    expectError(await founder.patch(`/api/users/${id}/role`, { role: 'BOSS' }), 400);
    expectError(await founder.patch('/api/users/usr_missing/role', { role: 'CANDIDATE' }), 404);
    expectError(await cofounder.patch(`/api/users/${id}/role`, { role: 'FOUNDER' }), 403);
    expectError(await cofounder.patch(`/api/users/${ids.founder}/role`, { role: 'CANDIDATE' }), 403);
    expectError(await cofounder.patch(`/api/users/${ids.founder}/status`, { status: 'SUSPENDED' }), 403);
  });

  it('protects the last active founder', async () => {
    expectError(await founder.patch(`/api/users/${ids.founder}/role`, { role: 'CO_FOUNDER' }), 409, 'CONFLICT');
    expectError(await founder.patch(`/api/users/${ids.founder}/status`, { status: 'SUSPENDED' }), 409, 'CONFLICT');
    expectError(await founder.patch(`/api/users/${ids[CANDIDATES[0]!]}/status`, { status: 'INVITED' }), 400);
  });

  it('transfers ownership (founder only, exact confirmation) and back', async () => {
    const coId = ids[COFOUNDER]!;
    expectError(
      await cofounder.post('/api/users/transfer-ownership', { targetUserId: ids.founder, confirmEmail: FOUNDER }),
      403,
    );
    expectError(
      await founder.post('/api/users/transfer-ownership', { targetUserId: coId, confirmEmail: 'x@y.zz' }),
      400,
    );
    expectError(
      await founder.post('/api/users/transfer-ownership', {
        targetUserId: ids[CANDIDATES[0]!],
        confirmEmail: CANDIDATES[0],
      }),
      400,
    );
    expectError(
      await founder.post('/api/users/transfer-ownership', { targetUserId: 'usr_nope', confirmEmail: 'a@b.cc' }),
      404,
    );

    const res = okData(
      await founder.post('/api/users/transfer-ownership', { targetUserId: coId, confirmEmail: COFOUNDER }),
    );
    expectShape(res.previousOwner, SHAPES.user, 'previousOwner');
    expectShape(res.newOwner, SHAPES.user, 'newOwner');
    expect(res.previousOwner.role).toBe('CO_FOUNDER');
    expect(res.newOwner.role).toBe('FOUNDER');
    expect(okData(await founder.get('/auth/session')).role).toBe('CO_FOUNDER');

    okData(await cofounder.post('/api/users/transfer-ownership', { targetUserId: ids.founder, confirmEmail: FOUNDER }));
    expect(okData(await founder.get('/auth/session')).role).toBe('FOUNDER');
    expect(okData(await cofounder.get('/auth/session')).role).toBe('CO_FOUNDER');
  });

  it('adopts the browser zone over the default, then never over a manual choice', async () => {
    const c = cand[0]!;
    expect(okData(await c.get('/auth/session'))).toMatchObject({ timezone: 'Asia/Kolkata', timezoneSource: 'default' });
    const synced = okData(await c.patch('/api/me/timezone', { timezone: 'America/Toronto' }));
    expect(synced).toMatchObject({ applied: true, user: { timezone: 'America/Toronto', timezoneSource: 'auto' } });
    expectShape(synced.user, SHAPES.user, 'UserDTO');
    expect(okData(await c.patch('/api/me/timezone', { timezone: 'America/Toronto' })).applied).toBe(false);
    expectError(await c.patch('/api/me/timezone', { timezone: 'Mars/Olympus' }), 400);
    expectError(await c.patch('/api/me/timezone', {}), 400);
  });

  it('updates the own profile and validates the timezone', async () => {
    const me = okData(
      await cand[0]!.patch('/api/users/profile', { fullName: 'Candidate One', timezone: 'America/New_York' }),
    );
    expectShape(me, SHAPES.user, 'UserDTO');
    expect(me).toMatchObject({ fullName: 'Candidate One', timezone: 'America/New_York' });
    expectError(await cand[0]!.patch('/api/users/profile', { fullName: 'Candidate One', timezone: 'Not/AZone' }), 400);
    // One-letter names are real names now; a name needs letters and no invisible characters.
    expectError(await cand[0]!.patch('/api/users/profile', { fullName: '12' }), 400);
    expectError(await cand[0]!.patch('/api/users/profile', { fullName: 'Ad\u200Bmin' }), 400);
    // Mass assignment is ignored: role stays CANDIDATE.
    const after = okData(await cand[0]!.patch('/api/users/profile', { fullName: 'Candidate One', role: 'FOUNDER' }));
    expect(after.role).toBe('CANDIDATE');
    expect(after.timezone).toBe('America/New_York');
    // Picked by the person: auto-detection never replaces it.
    expect(after.timezoneSource).toBe('manual');
    const kept = okData(await cand[0]!.patch('/api/me/timezone', { timezone: 'America/Toronto' }));
    expect(kept).toMatchObject({ applied: false, user: { timezone: 'America/New_York', timezoneSource: 'manual' } });
  });
});

describe('settings', () => {
  it('assigns interviewers automatically by default; this suite turns it off to test manual assignment', async () => {
    expect(okData(await founder.get('/api/settings')).autoAssignInterviewers).toBe(true);
    expectError(await founder.patch('/api/settings', { autoAssignInterviewers: 'yes' }), 400);
    // Every later booking in this file must start with no interviewer (the flows below assign by hand).
    // Automatic assignment itself is covered against D1 in api/src/routes/auto-assign.test.ts.
    expect(okData(await founder.patch('/api/settings', { autoAssignInterviewers: false })).autoAssignInterviewers).toBe(
      false,
    );
  });

  it('can be read by every role', async () => {
    for (const c of [founder, cofounder, interviewer, cand[0]!]) {
      const s = okData(await c.get('/api/settings'));
      expectShape(s, SHAPES.settings, 'PlatformSettings');
    }
  });

  it('patches valid settings as admin and rejects invalid ones', async () => {
    const s = okData(await founder.patch('/api/settings', { bufferMinutes: 15, defaultCapacityPerSlot: 1 }));
    expectShape(s, SHAPES.settings, 'PlatformSettings');
    expect(s.defaultCapacityPerSlot).toBe(1);
    // One seat per slot (docs/SCHEDULE_SETTINGS.md): 1 is the only seat count accepted.
    expectError(await founder.patch('/api/settings', { defaultCapacityPerSlot: 2 }), 400, 'VALIDATION_ERROR');
    okData(await cofounder.patch('/api/settings', { cancelCutoffHours: 12 }));

    expectError(await founder.patch('/api/settings', {}), 400);
    expectError(await founder.patch('/api/settings', [1, 2]), 400);
    expectError(await founder.patch('/api/settings', { nope: 1 }), 400);
    expectError(await founder.patch('/api/settings', { defaultDurationMin: 30 }), 400);
    expectError(await founder.patch('/api/settings', { bufferMinutes: '15' }), 400);
    expectError(await founder.patch('/api/settings', { windowStartHourIst: 20, windowEndHourIst: 9 }), 400);
    expectError(await founder.patch('/api/settings', { defaultRubric: [] }), 400);
    expectError(
      await founder.patch('/api/settings', {
        defaultBreaks: [{ id: 'b', label: 'B', startMinuteIst: 600, endMinuteIst: 500 }],
      }),
      400,
    );
    // An invalid key aborts the whole patch.
    expectError(await founder.patch('/api/settings', { bufferMinutes: 5, defaultCapacityPerSlot: 0 }), 400);
    expect(okData(await founder.get('/api/settings')).bufferMinutes).toBe(15);
  });

  it('is read-only for interviewers and candidates', async () => {
    expectError(await interviewer.patch('/api/settings', { bufferMinutes: 5 }), 403, 'FORBIDDEN');
    expectError(await cand[0]!.patch('/api/settings', { bufferMinutes: 5 }), 403, 'FORBIDDEN');
  });
});

const interviewSlots = (slots: any[]) => slots.filter((s) => s.slotType === 'INTERVIEW');

describe('slots', () => {
  it('generates a Saturday from the template', async () => {
    const slots = okData(await founder.post('/api/slots/generate', { dateIst: S1 }));
    for (const s of slots) expectShape(s, SHAPES.slot, 'SlotDTO');
    const iv = interviewSlots(slots);
    const breaks = slots.filter((s: any) => s.slotType === 'BREAK');
    expect(iv.length).toBeGreaterThanOrEqual(5);
    expect(breaks.length).toBeGreaterThanOrEqual(1);
    expect(iv.every((s: any) => s.status === 'OPEN' && s.capacity === 1 && s.availableSeats === 1)).toBe(true);
    expect(breaks.every((s: any) => s.status === 'BLOCKED' && s.capacity === 0)).toBe(true);
    expect(slots.every((s: any) => s.dateIst === S1)).toBe(true);
  });

  it('rejects non-Saturdays and bad dates', async () => {
    expectError(await founder.post('/api/slots/generate', { dateIst: nonSaturday() }), 400, 'VALIDATION_ERROR');
    expectError(await founder.post('/api/slots/generate', { dateIst: '2026-02-30' }), 400);
    expectError(await founder.post('/api/slots/generate', {}), 400);
  });

  it('refuses a duplicate generate (409) and regenerates unbooked days on request', async () => {
    expectError(await founder.post('/api/slots/generate', { dateIst: S1 }), 409, 'CONFLICT');
    const first = okData(await founder.get(`/api/slots?dateIst=${S1}`));
    const again = okData(await cofounder.post('/api/slots/generate', { dateIst: S1, replaceOpenUnbooked: true }));
    expect(again.length).toBe(first.length);
    expect(again.map((s: any) => s.id)).not.toEqual(first.map((s: any) => s.id));
    const listed = okData(await cand[0]!.get(`/api/slots?dateIst=${S1}`));
    expect(listed.map((s: any) => s.id)).toEqual(again.map((s: any) => s.id));
    slotsS1 = interviewSlots(listed);
  });

  it('is managed by admins only', async () => {
    expectError(await interviewer.post('/api/slots/generate', { dateIst: S2 }), 403);
    expectError(await cand[0]!.post('/api/slots/generate', { dateIst: S2 }), 403);
    expectError(await cand[0]!.patch(`/api/slots/${slotsS1[0].id}`, { status: 'BLOCKED' }), 403);
  });

  it('lists anonymized slots for candidates', async () => {
    const listed = okData(await cand[1]!.get('/api/slots'));
    for (const s of listed) {
      expectShape(s, SHAPES.slot, 'SlotDTO');
      expect(Object.keys(s)).not.toContain('candidateId');
    }
  });

  it('updates, blocks and reopens a slot', async () => {
    const id = slotsS1[5].id;
    const blocked = okData(await founder.patch(`/api/slots/${id}`, { status: 'BLOCKED', label: 'Held back' }));
    expectShape(blocked, SHAPES.slot, 'SlotDTO');
    expect(blocked).toMatchObject({ status: 'BLOCKED', label: 'Held back' });
    expectError(await cand[4]!.post('/api/bookings', { slotId: id, idempotencyKey: 'e2e-blocked' }), 409, 'SLOT_FULL');
    const reopened = okData(await founder.patch(`/api/slots/${id}`, { status: 'OPEN', capacity: 1 }));
    expect(reopened).toMatchObject({ status: 'OPEN', capacity: 1, availableSeats: 1 });
    expectError(await founder.patch(`/api/slots/${id}`, { capacity: 2 }), 400, 'VALIDATION_ERROR');

    expectError(await founder.patch(`/api/slots/${id}`, { status: 'FULL' }), 400);
    expectError(await founder.patch(`/api/slots/${id}`, { capacity: 0 }), 400);
    expectError(await founder.patch(`/api/slots/${id}`, { capacity: 'lots' }), 400);
    expectError(await founder.patch('/api/slots/slt_missing', { status: 'OPEN' }), 404);
    const brk = okData(await founder.get(`/api/slots?dateIst=${S1}`)).find((s: any) => s.slotType === 'BREAK');
    expectError(await founder.patch(`/api/slots/${brk.id}`, { status: 'OPEN' }), 400);
  });

  it('edits the time of an unbooked slot and refuses overlaps and bad input (docs/SLOT_EDITING.md)', async () => {
    const slot = slotsS1[slotsS1.length - 1]; // the last slot of the day: nothing books it in this suite
    const startMs = new Date(slot.startUtc).getTime();

    // Shorten to 45 minutes: same start, end moves 15 minutes earlier.
    const shorter = okData(await founder.patch(`/api/slots/${slot.id}`, { durationMin: 45 }));
    expect(shorter.startUtc).toBe(slot.startUtc);
    expect(new Date(shorter.endUtc).getTime() - startMs).toBe(45 * 60_000);
    // Back to 60 so later tests see the slot as generated.
    const restored = okData(await founder.patch(`/api/slots/${slot.id}`, { durationMin: 60 }));
    expect(restored.endUtc).toBe(slot.endUtc);

    // Moving it onto the first slot of the day overlaps it.
    const first = slotsS1[0];
    const firstIstMinute =
      (new Date(first.startUtc).getUTCHours() * 60 + new Date(first.startUtc).getUTCMinutes() + 330) % 1440;
    expectError(await founder.patch(`/api/slots/${slot.id}`, { startMinuteIst: firstIstMinute }), 409, 'CONFLICT');
    expectError(await founder.patch(`/api/slots/${slot.id}`, { durationMin: 50 }), 400); // interviews are 45 or 60
    expectError(await founder.patch(`/api/slots/${slot.id}`, { startMinuteIst: 601 }), 400); // not a 5-minute mark
    expectError(await founder.patch(`/api/slots/${slot.id}`, { durationMin: 45, capacity: 3 }), 400); // not mixed
    expectError(await interviewer.patch(`/api/slots/${slot.id}`, { durationMin: 45 }), 403);
  });
});

describe('bookings', () => {
  let bk1: any;
  let bk2: any;

  it('books a slot (candidate) with the BookingDTO shape and no identity fields', async () => {
    const res = await cand[0]!.post('/api/bookings', {
      slotId: slotsS1[0].id,
      idempotencyKey: 'e2e-k1',
      topicNote: 'DSA',
    });
    bk1 = okData(res, 201);
    expectShape(bk1, SHAPES.booking, 'BookingDTO');
    expect(bk1).toMatchObject({
      status: 'CONFIRMED',
      slotId: slotsS1[0].id,
      candidateId: ids[CANDIDATES[0]!],
      topicNote: 'DSA',
    });
    expect(bk1).not.toHaveProperty('candidateEmail');
  });

  it('replays an idempotent retry and refuses a key owned by someone else', async () => {
    const replay = okData(await cand[0]!.post('/api/bookings', { slotId: slotsS1[0].id, idempotencyKey: 'e2e-k1' }));
    expect(replay.id).toBe(bk1.id);
    expectError(
      await cand[1]!.post('/api/bookings', { slotId: slotsS1[0].id, idempotencyKey: 'e2e-k1' }),
      409,
      'CONFLICT',
    );
  });

  it('one booking fills a slot (one seat): a second candidate gets SLOT_FULL', async () => {
    const slot = okData(await cand[2]!.get(`/api/slots?dateIst=${S1}`)).find((s: any) => s.id === slotsS1[0].id);
    expect(slot).toMatchObject({ bookedCount: 1, availableSeats: 0, status: 'FULL' });
    expectError(
      await cand[1]!.post('/api/bookings', { slotId: slotsS1[0].id, idempotencyKey: 'e2e-k3' }),
      409,
      'SLOT_FULL',
    );
    // cand2 books another slot instead (cancelled in a later test).
    bk2 = okData(await cand[1]!.post('/api/bookings', { slotId: slotsS1[2].id, idempotencyKey: 'e2e-k2' }), 201);
  });

  it('enforces the active-booking limit', async () => {
    expectError(
      await cand[0]!.post('/api/bookings', { slotId: slotsS1[1].id, idempotencyKey: 'e2e-k1b' }),
      409,
      'DUPLICATE_BOOKING',
    );
    const mine = okData(await cand[0]!.get('/api/bookings/mine'));
    expect(mine.map((b: any) => b.id)).toEqual([bk1.id]);
    for (const b of mine) expectShape(b, SHAPES.booking, 'BookingDTO');
  });

  it('validates booking input and role', async () => {
    expectError(await cand[2]!.post('/api/bookings', { slotId: slotsS1[1].id }), 400);
    expectError(await cand[2]!.post('/api/bookings', { idempotencyKey: 'e2e-x' }), 404);
    expectError(await interviewer.post('/api/bookings', { slotId: slotsS1[1].id, idempotencyKey: 'e2e-i' }), 403);
  });

  it('refuses started slots and closed bookings', async () => {
    const past = okData(await founder.post('/api/slots/generate', { dateIst: PAST }));
    ids.pastSlot = interviewSlots(past)[0].id;
    expectError(
      await cand[2]!.post('/api/bookings', { slotId: ids.pastSlot, idempotencyKey: 'e2e-past' }),
      400,
      'CUTOFF_PASSED',
    );

    okData(await founder.patch('/api/settings', { bookingsOpen: false }));
    expectError(await cand[2]!.post('/api/bookings', { slotId: slotsS1[1].id, idempotencyKey: 'e2e-closed' }), 403);
    okData(await founder.patch('/api/settings', { bookingsOpen: true }));
  });

  it('cancels with a reason, releases the seat, and refuses a double cancel', async () => {
    expectError(await cand[1]!.del(`/api/bookings/${bk2.id}`, { reason: '' }), 400);
    expectError(await cand[1]!.del(`/api/bookings/${bk2.id}`), 400);
    expectError(await cand[2]!.del(`/api/bookings/${bk2.id}`, { reason: 'not mine' }), 403);
    const cancelled = okData(await cand[1]!.del(`/api/bookings/${bk2.id}`, { reason: 'Clash with exam' }));
    expectShape(cancelled, SHAPES.booking, 'BookingDTO');
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelReason: 'Clash with exam' });
    const slot = okData(await cand[1]!.get(`/api/slots?dateIst=${S1}`)).find((s: any) => s.id === slotsS1[2].id);
    expect(slot).toMatchObject({ bookedCount: 0, availableSeats: 1, status: 'OPEN' });
    expectError(await cand[1]!.del(`/api/bookings/${bk2.id}`, { reason: 'again please' }), 409, 'CONFLICT');
    expectError(await cand[1]!.del('/api/bookings/bkg_missing', { reason: 'nothing' }), 404);
  });

  it('reschedules atomically and replays the same key', async () => {
    const body = { newSlotId: slotsS1[1].id, reason: 'Moving later', idempotencyKey: 'e2e-r1' };
    expectError(await cand[1]!.post(`/api/bookings/${bk1.id}/reschedule`, body), 403);
    expectError(
      await cand[0]!.post(`/api/bookings/${bk1.id}/reschedule`, {
        ...body,
        newSlotId: slotsS1[0].id,
        idempotencyKey: 'e2e-r0',
      }),
      400,
    );
    const moved = okData(await cand[0]!.post(`/api/bookings/${bk1.id}/reschedule`, body));
    expectShape(moved, SHAPES.booking, 'BookingDTO');
    expect(moved).toMatchObject({ status: 'CONFIRMED', slotId: slotsS1[1].id, rescheduledFromId: bk1.id });
    const replay = okData(await cand[0]!.post(`/api/bookings/${bk1.id}/reschedule`, body));
    expect(replay.id).toBe(moved.id);
    const mine = okData(await cand[0]!.get('/api/bookings/mine'));
    expect(mine.find((b: any) => b.id === bk1.id).status).toBe('RESCHEDULED');
    expectError(
      await cand[0]!.post(`/api/bookings/${bk1.id}/reschedule`, { ...body, idempotencyKey: 'e2e-r2' }),
      409,
      'CONFLICT',
    );
    ids.bk1b = moved.id;
  });

  it('enforces the cancellation cutoff for candidates but not admins', async () => {
    const slot = slotsS1[1];
    const hours = Math.ceil((Date.parse(slot.startUtc) - Date.now()) / 3_600_000) + 1;
    expect(hours).toBeLessThanOrEqual(336);
    okData(await founder.patch('/api/settings', { cancelCutoffHours: hours }));
    try {
      expectError(await cand[0]!.del(`/api/bookings/${ids.bk1b}`, { reason: 'Too late now' }), 400, 'CUTOFF_PASSED');
      expectError(
        await cand[0]!.post(`/api/bookings/${ids.bk1b}/reschedule`, {
          newSlotId: slotsS1[2].id,
          reason: 'Too late now',
          idempotencyKey: 'e2e-late',
        }),
        400,
        'CUTOFF_PASSED',
      );
    } finally {
      okData(await founder.patch('/api/settings', { cancelCutoffHours: 12 }));
    }
  });

  it('lists all bookings with identity for admins only', async () => {
    const all = okData(await cofounder.get('/api/bookings'));
    for (const b of all) {
      expectShape(b, SHAPES.booking, 'BookingDTO');
      expectShape(b, SHAPES.bookingIdentity, 'BookingDTO(admin)');
    }
    expect(all.find((b: any) => b.id === ids.bk1b)).toMatchObject({ candidateEmail: CANDIDATES[0] });
    const byDate = okData(await founder.get(`/api/bookings?dateIst=${S1}`));
    expect(byDate.every((b: any) => b.slotDateIst === S1)).toBe(true);
    expectError(await interviewer.get('/api/bookings'), 403);
    expectError(await cand[0]!.get('/api/bookings'), 403);
  });

  it('books manually as admin with a full BookingDTO', async () => {
    const manual = okData(
      await founder.post('/api/admin/bookings', {
        candidateId: ids[CANDIDATES[2]!],
        slotId: slotsS1[2].id,
        topicNote: 'Manual',
      }),
      201,
    );
    expectShape(manual, SHAPES.booking, 'BookingDTO');
    expectShape(manual, SHAPES.bookingIdentity, 'BookingDTO(admin)');
    expect(manual).toMatchObject({ status: 'CONFIRMED', candidateEmail: CANDIDATES[2], topicNote: 'Manual' });
    ids.bk3 = manual.id;

    expectError(
      await founder.post('/api/admin/bookings', { candidateId: ids[INTERVIEWER], slotId: slotsS1[2].id }),
      400,
    );
    expectError(
      await founder.post('/api/admin/bookings', { candidateId: ids[CANDIDATES[2]!], slotId: slotsS1[3].id }),
      409,
      'DUPLICATE_BOOKING',
    );
    expectError(
      await founder.post('/api/admin/bookings', { candidateId: ids[CANDIDATES[3]!], slotId: 'slt_none' }),
      409,
      'SLOT_FULL',
    );
    // The API contract: manual bookings still need a slot that has not started.
    expectError(
      await founder.post('/api/admin/bookings', { candidateId: ids[CANDIDATES[3]!], slotId: ids.pastSlot }),
      400,
      'CUTOFF_PASSED',
    );
    // slotsS1[1] holds bk1b: one seat, so even an admin cannot add a second candidate.
    expectError(
      await founder.post('/api/admin/bookings', { candidateId: ids[CANDIDATES[1]!], slotId: slotsS1[1].id }),
      409,
      'SLOT_FULL',
    );
    // slotsS1[0] is free again since bk1 was rescheduled out of it.
    ids.bk2b = okData(
      await founder.post('/api/admin/bookings', { candidateId: ids[CANDIDATES[1]!], slotId: slotsS1[0].id }),
      201,
    ).id;
  });

  it('assigns interviewers, refuses clashes and non-staff, and returns the booking', async () => {
    const assigned = okData(
      await founder.post(`/api/admin/bookings/${ids.bk1b}/assign`, { interviewerId: ids[INTERVIEWER] }),
    );
    expectShape(assigned, SHAPES.booking, 'BookingDTO');
    expectShape(assigned, SHAPES.bookingIdentity, 'BookingDTO(admin)');
    expect(assigned).toMatchObject({
      id: ids.bk1b,
      interviewerId: ids[INTERVIEWER],
      interviewerName: 'Ivy Interviewer',
    });

    // One seat per slot, so two bookings can only clash in two overlapping slots. The API never
    // creates overlapping slots, so bk2b's slot is moved 30 minutes into bk1b's (local D1) for this
    // check and put back afterwards. The message names the time in IST and the other candidate.
    okData(await cofounder.post(`/api/admin/bookings/${ids.bk2b}/assign`, { interviewerId: ids[INTERVIEWER2] }));
    const [bk2bSlot, bk1bSlot] = [slotsS1[0], slotsS1[1]];
    const shifted = (iso: string) => new Date(Date.parse(iso) + 30 * 60_000).toISOString();
    await localSql(
      `UPDATE interview_slots SET start_utc = '${shifted(bk1bSlot.startUtc)}', end_utc = '${shifted(bk1bSlot.endUtc)}' WHERE id = '${bk2bSlot.id}'`,
    );
    try {
      const clash = await founder.post(`/api/admin/bookings/${ids.bk2b}/assign`, { interviewerId: ids[INTERVIEWER] });
      expectError(clash, 409, 'CONFLICT');
      expect(clash.body.error?.message).toMatch(
        /^Ivy Interviewer already has an interview .+ IST \(with .+\)\. Choose another interviewer or time\.$/,
      );
    } finally {
      await localSql(
        `UPDATE interview_slots SET start_utc = '${bk2bSlot.startUtc}', end_utc = '${bk2bSlot.endUtc}' WHERE id = '${bk2bSlot.id}'`,
      );
    }
    // Founders and co-founders are not interviewers unless foundersCanInterview is on
    // (docs/INTERVIEWER_ASSIGNMENT.md).
    for (const who of [ids.founder, ids[COFOUNDER]]) {
      expectError(
        await founder.post(`/api/admin/bookings/${ids.bk2b}/assign`, { interviewerId: who }),
        400,
        'VALIDATION_ERROR',
      );
    }
    expectError(
      await founder.post(`/api/admin/bookings/${ids.bk2b}/assign`, { interviewerId: ids[CANDIDATES[0]!] }),
      400,
    );
    expectError(await founder.post('/api/admin/bookings/bkg_missing/assign', { interviewerId: ids[INTERVIEWER] }), 404);
    const second = okData(
      await cofounder.post(`/api/admin/bookings/${ids.bk2b}/assign`, { interviewerId: ids[INTERVIEWER2] }),
    );
    expect(second.interviewerId).toBe(ids[INTERVIEWER2]);
    const unchanged = okData(
      await cofounder.post(`/api/admin/bookings/${ids.bk2b}/assign`, { interviewerId: ids[INTERVIEWER2] }),
    );
    expect(unchanged.interviewerId).toBe(ids[INTERVIEWER2]);
    const unassigned = okData(await cofounder.post(`/api/admin/bookings/${ids.bk3}/assign`, { interviewerId: null }));
    expect(unassigned.interviewerId).toBeNull();
    expectError(
      await interviewer.post(`/api/admin/bookings/${ids.bk3}/assign`, { interviewerId: ids[INTERVIEWER] }),
      403,
    );
  });

  it('refuses to regenerate a Saturday that has bookings', async () => {
    expectError(await founder.post('/api/slots/generate', { dateIst: S1, replaceOpenUnbooked: true }), 409);
    expectError(await founder.patch(`/api/slots/${slotsS1[1].id}`, { status: 'CANCELLED' }), 409);
    // (A capacity check used to live here: lowering a two-booked slot to 1 seat was a 409. With one seat
    // per slot, 1 is the only capacity the API accepts, so there is nothing left to lower.)
  });
});

describe('waitlist', () => {
  let w4: any;
  let w5: any;

  it('joins a Saturday waitlist in FIFO order', async () => {
    w4 = okData(await cand[3]!.post('/api/bookings/waitlist', { targetDateIst: S2 }), 201);
    expectShape(w4, SHAPES.waitlist, 'WaitlistDTO');
    expect(w4).toMatchObject({ status: 'WAITING', position: 1, preferredSlotId: null });
    w5 = okData(await cand[4]!.post('/api/bookings/waitlist', { targetDateIst: S2 }), 201);
    expect(w5.position).toBe(2);
    expectError(await cand[3]!.post('/api/bookings/waitlist', { targetDateIst: S2 }), 409);
    expectError(await cand[3]!.post('/api/bookings/waitlist', { targetDateIst: nonSaturday() }), 400);
    expectError(await interviewer.post('/api/bookings/waitlist', { targetDateIst: S2 }), 403);
  });

  it('refuses an unknown preferred slot with 4xx', async () => {
    const res = await cand[2]!.post('/api/bookings/waitlist', {
      targetDateIst: S3,
      preferredSlotId: 'slt_does_not_exist',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it('records a preferred slot label', async () => {
    const w = okData(
      await cand[2]!.post('/api/bookings/waitlist', { targetDateIst: S1, preferredSlotId: slotsS1[0].id }),
      201,
    );
    expect(w.preferredSlotLabel).toBe(`${S1} · ${slotsS1[0].label}`);
    ids.w3 = w.id;
  });

  it('lists own entries and leaves (once, own only)', async () => {
    const mine = okData(await cand[4]!.get('/api/bookings/waitlist'));
    expect(mine.map((w: any) => w.id)).toEqual([w5.id]);
    expectError(await cand[3]!.del(`/api/bookings/waitlist/${w5.id}`), 403);
    const left = okData(await cand[4]!.del(`/api/bookings/waitlist/${w5.id}`));
    expect(left.status).toBe('CANCELLED');
    expectError(await cand[4]!.del(`/api/bookings/waitlist/${w5.id}`), 409);
    expectError(await cand[4]!.del('/api/bookings/waitlist/wtl_missing'), 404);
  });

  it('lets admins list and offer, with valid transitions only', async () => {
    const all = okData(await founder.get('/api/admin/waitlists'));
    for (const w of all) expectShape(w, { ...SHAPES.waitlist, candidateName: 'string' }, 'WaitlistDTO(admin)');
    expect(all.find((w: any) => w.id === w4.id).candidateName).toBe('Candidate 4');

    expectError(await founder.patch(`/api/admin/waitlists/${w4.id}`, { status: 'CONVERTED' }), 409);
    const offered = okData(await founder.patch(`/api/admin/waitlists/${w4.id}`, { status: 'OFFERED' }));
    expect(offered.status).toBe('OFFERED');
    expect(Date.parse(offered.offerExpiresAt)).toBeGreaterThan(Date.now());
    expectError(await founder.patch(`/api/admin/waitlists/${w4.id}`, { status: 'CONVERTED' }), 409);
    expectError(await founder.patch(`/api/admin/waitlists/${w4.id}`, { status: 'WAITING' }), 409);
    expectError(await founder.patch('/api/admin/waitlists/wtl_missing', { status: 'OFFERED' }), 404);
    expectError(await cand[3]!.patch(`/api/admin/waitlists/${w4.id}`, { status: 'CANCELLED' }), 403);
    expectError(await cand[3]!.get('/api/admin/waitlists'), 403);
  });

  it('converts the entry when the candidate books that Saturday', async () => {
    const slots = interviewSlots(okData(await founder.post('/api/slots/generate', { dateIst: S2 })));
    ids.s2slot = slots[0].id;
    okData(await cand[3]!.post('/api/bookings', { slotId: slots[0].id, idempotencyKey: 'e2e-w4' }), 201);
    const mine = okData(await cand[3]!.get('/api/bookings/waitlist'));
    expect(mine.find((w: any) => w.id === w4.id).status).toBe('CONVERTED');
  });
});

describe('switch requests', () => {
  let sw: any;

  it('creates, validates and cancels a switch request', async () => {
    const body = { requesterBookingId: ids.bk1b, targetSlotId: slotsS1[3].id, reason: 'Prefer later' };
    expectError(await cand[1]!.post('/api/bookings/switch-requests', body), 403);
    expectError(await cand[0]!.post('/api/bookings/switch-requests', { ...body, targetSlotId: slotsS1[1].id }), 400);
    expectError(await cand[0]!.post('/api/bookings/switch-requests', { ...body, reason: 'x' }), 400);
    expectError(await interviewer.post('/api/bookings/switch-requests', body), 403);
    sw = okData(await cand[0]!.post('/api/bookings/switch-requests', body), 201);
    expectShape(sw, SHAPES.switchRequest, 'SlotSwitchRequestDTO');
    expect(sw).toMatchObject({
      status: 'PENDING',
      targetSlotId: slotsS1[3].id,
      currentSlotLabel: `${S1} · ${slotsS1[1].label}`,
    });
    expectError(await cand[0]!.post('/api/bookings/switch-requests', body), 409);
    expect(okData(await cand[0]!.get('/api/bookings/switch-requests')).map((r: any) => r.id)).toEqual([sw.id]);
    expectError(await cand[1]!.del(`/api/bookings/switch-requests/${sw.id}`), 403);
    expect(okData(await cand[0]!.del(`/api/bookings/switch-requests/${sw.id}`)).status).toBe('CANCELLED');
    expectError(await cand[0]!.del(`/api/bookings/switch-requests/${sw.id}`), 409);
  });

  it('approves a switch: the booking moves and the response is the request DTO', async () => {
    sw = okData(
      await cand[0]!.post('/api/bookings/switch-requests', {
        requesterBookingId: ids.bk1b,
        targetSlotId: slotsS1[3].id,
        reason: 'Prefer later',
      }),
      201,
    );
    const all = okData(await founder.get('/api/admin/switch-requests'));
    for (const r of all)
      expectShape(r, { ...SHAPES.switchRequest, requesterName: 'string' }, 'SlotSwitchRequestDTO(admin)');
    expectError(await cand[0]!.get('/api/admin/switch-requests'), 403);
    expectError(await interviewer.post(`/api/admin/switch-requests/${sw.id}/review`, { decision: 'APPROVE' }), 403);
    expectError(await founder.post(`/api/admin/switch-requests/${sw.id}/review`, { decision: 'MAYBE' }), 400);

    const reviewed = okData(await founder.post(`/api/admin/switch-requests/${sw.id}/review`, { decision: 'APPROVE' }));
    expectShape(reviewed, SHAPES.switchRequest, 'SlotSwitchRequestDTO');
    expect(reviewed).toMatchObject({ id: sw.id, status: 'APPROVED' });
    expectError(await founder.post(`/api/admin/switch-requests/${sw.id}/review`, { decision: 'APPROVE' }), 409);

    const mine = okData(await cand[0]!.get('/api/bookings/mine'));
    expect(mine.find((b: any) => b.id === ids.bk1b).status).toBe('RESCHEDULED');
    const moved = mine.find((b: any) => b.status === 'CONFIRMED');
    expect(moved).toMatchObject({ slotId: slotsS1[3].id, rescheduledFromId: ids.bk1b });
    ids.bk1d = moved.id;
  });

  it('rejects a switch only with a note', async () => {
    const req = okData(
      await cand[0]!.post('/api/bookings/switch-requests', {
        requesterBookingId: ids.bk1d,
        targetSlotId: slotsS1[4].id,
        reason: 'One more move',
      }),
      201,
    );
    expectError(await cofounder.post(`/api/admin/switch-requests/${req.id}/review`, { decision: 'REJECT' }), 400);
    const rejected = okData(
      await cofounder.post(`/api/admin/switch-requests/${req.id}/review`, {
        decision: 'REJECT',
        reviewNote: 'No seats',
      }),
    );
    expect(rejected).toMatchObject({ id: req.id, status: 'REJECTED', reviewNote: 'No seats' });
    expectError(await founder.post('/api/admin/switch-requests/swr_missing/review', { decision: 'APPROVE' }), 404);
  });

  it('refuses to approve a switch into a slot that has already started', async () => {
    const req = okData(
      await cand[0]!.post('/api/bookings/switch-requests', {
        requesterBookingId: ids.bk1d,
        targetSlotId: ids.pastSlot,
        reason: 'Into the past',
      }),
      201,
    );
    expectError(
      await founder.post(`/api/admin/switch-requests/${req.id}/review`, { decision: 'APPROVE' }),
      400,
      'CUTOFF_PASSED',
    );
    const mine = okData(await cand[0]!.get('/api/bookings/mine'));
    expect(mine.find((b: any) => b.id === ids.bk1d).status).toBe('CONFIRMED');
    expect(okData(await cand[0]!.del(`/api/bookings/switch-requests/${req.id}`)).status).toBe('CANCELLED');
  });
});

describe('evaluations', () => {
  let evalId: string;
  let rubric: Array<{ id: string; maxScore: number }>;

  beforeAll(async () => {
    const slots = interviewSlots(okData(await founder.post('/api/slots/generate', { dateIst: S3 })));
    ids.s3slot = slots[0].id;
    ids.bk5 = okData(
      await founder.post('/api/admin/bookings', { candidateId: ids[CANDIDATES[4]!], slotId: slots[0].id }),
      201,
    ).id;
    okData(await founder.post(`/api/admin/bookings/${ids.bk5}/assign`, { interviewerId: ids[INTERVIEWER] }));
    rubric = okData(await interviewer.get('/api/settings')).defaultRubric;
  });

  it('refuses attendance before the interview starts', async () => {
    expectError(
      await interviewer.post('/api/evaluations/attendance', { bookingId: ids.bk5, attendance: 'PRESENT' }),
      409,
    );
  });

  it('shows interviewers only their assigned bookings', async () => {
    const mine = okData(await interviewer.get('/api/evaluations/assigned'));
    for (const b of mine) expectShape(b, { ...SHAPES.booking, ...SHAPES.bookingIdentity }, 'BookingDTO(assigned)');
    expect(mine.every((b: any) => b.interviewerId === ids[INTERVIEWER])).toBe(true);
    expect(mine.map((b: any) => b.id)).toContain(ids.bk5);
    expect(mine.map((b: any) => b.id)).not.toContain(ids.bk2b);
    const admin = okData(await founder.get('/api/evaluations/assigned'));
    expect(admin.map((b: any) => b.id)).toEqual(expect.arrayContaining([ids.bk5, ids.bk2b]));
    expectError(await cand[0]!.get('/api/evaluations/assigned'), 403);
  });

  it('marks attendance once the interview has started (time moved via local D1)', async () => {
    const start = new Date(Date.now() - 30 * 60_000).toISOString();
    const end = new Date(Date.now() + 30 * 60_000).toISOString();
    await localSql(`UPDATE interview_slots SET start_utc = '${start}', end_utc = '${end}' WHERE id = '${ids.s3slot}'`);

    expectError(
      await interviewer.post('/api/evaluations/attendance', { bookingId: ids.bk2b, attendance: 'PRESENT' }),
      403,
    );
    expectError(
      await interviewer.post('/api/evaluations/attendance', { bookingId: ids.bk5, attendance: 'MAYBE' }),
      400,
    );
    expectError(await cand[4]!.post('/api/evaluations/attendance', { bookingId: ids.bk5, attendance: 'PRESENT' }), 403);
    const marked = okData(
      await interviewer.post('/api/evaluations/attendance', { bookingId: ids.bk5, attendance: 'LATE' }),
    );
    expectShape(marked, { ...SHAPES.booking, ...SHAPES.bookingIdentity }, 'BookingDTO');
    expect(marked).toMatchObject({ id: ids.bk5, status: 'COMPLETED', attendance: 'LATE' });
  });

  it('saves a scorecard validated against the rubric', async () => {
    const scores = rubric.map((r) => ({ criterionId: r.id, score: Math.min(4, r.maxScore) }));
    const body = {
      bookingId: ids.bk5,
      scores,
      outcome: 'YES',
      privateNotes: 'PRIVATE: hesitant on graphs',
      candidateFeedback: 'Good fundamentals, practise graphs.',
    };
    expectError(await interviewer.post('/api/evaluations', { ...body, outcome: 'MEH' }), 400);
    expectError(await interviewer.post('/api/evaluations', { ...body, scores: scores.slice(1) }), 400);
    expectError(
      await interviewer.post('/api/evaluations', { ...body, scores: scores.map((s) => ({ ...s, score: 99 })) }),
      400,
    );
    expectError(await interviewer2.post('/api/evaluations', body), 403);
    expectError(await cand[4]!.post('/api/evaluations', body), 403);
    const saved = okData(await interviewer.post('/api/evaluations', body));
    expectShape(saved, SHAPES.evaluation, 'EvaluationDTO');
    expect(saved).toMatchObject({
      bookingId: ids.bk5,
      interviewerId: ids[INTERVIEWER],
      outcome: 'YES',
      privateNotes: 'PRIVATE: hesitant on graphs',
      isPublished: false,
      overallScore: 4,
    });
    evalId = saved.id;
    expectError(
      await interviewer.post('/api/evaluations/attendance', { bookingId: ids.bk5, attendance: 'NO_SHOW' }),
      409,
    );
  });

  it('lists evaluations per role', async () => {
    const own = okData(await interviewer.get('/api/evaluations'));
    expect(own.map((e: any) => e.id)).toEqual([evalId]);
    for (const e of own) expectShape(e, SHAPES.evaluation, 'EvaluationDTO');
    expect(okData(await interviewer2.get('/api/evaluations'))).toEqual([]);
    expect(okData(await founder.get('/api/evaluations')).map((e: any) => e.id)).toContain(evalId);
    expectError(await cand[4]!.get('/api/evaluations'), 403);
    expect(okData(await cand[4]!.get('/api/bookings/results'))).toEqual([]);
  });

  it('publishes (admin only); candidates see only published results without private notes', async () => {
    expectError(await interviewer.post(`/api/evaluations/${evalId}/publish`, { publish: true }), 403);
    expectError(await founder.post('/api/evaluations/evl_missing/publish', { publish: true }), 404);
    const published = okData(await founder.post(`/api/evaluations/${evalId}/publish`, { publish: true }));
    expectShape(published, SHAPES.evaluation, 'EvaluationDTO');
    expect(published.isPublished).toBe(true);
    expect(published.publishedAt).toBeTruthy();

    const results = okData(await cand[4]!.get('/api/bookings/results'));
    expect(results).toHaveLength(1);
    expectShape(results[0], SHAPES.publishedEvaluation, 'PublishedEvaluationDTO');
    expect(results[0]).not.toHaveProperty('privateNotes');
    expect(results[0]).not.toHaveProperty('interviewerId');
    expect(JSON.stringify(results)).not.toContain('PRIVATE');
    expect(results[0]).toMatchObject({ bookingId: ids.bk5, outcome: 'YES', slotDateIst: S3 });
    expect(okData(await cand[0]!.get('/api/bookings/results'))).toEqual([]);

    // Published scorecards are locked until withdrawn.
    expectError(
      await interviewer.post('/api/evaluations', {
        bookingId: ids.bk5,
        scores: rubric.map((r) => ({ criterionId: r.id, score: 1 })),
        outcome: 'NO',
        privateNotes: '',
        candidateFeedback: 'Changed my mind entirely.',
      }),
      409,
    );
    okData(await founder.post(`/api/evaluations/${evalId}/publish`, { publish: false }));
    expect(okData(await cand[4]!.get('/api/bookings/results'))).toEqual([]);
    okData(await founder.post(`/api/evaluations/${evalId}/publish`, { publish: true }));
    expect(okData(await cand[4]!.get('/api/bookings/results'))).toHaveLength(1);
  });
});

describe('ops', () => {
  let cr: any;
  let demo: any;

  it('creates and lists change requests (admin)', async () => {
    expectError(
      await founder.post('/api/ops/change-requests', { title: 'x', description: 'short', priority: 'P1' }),
      400,
    );
    expectError(
      await founder.post('/api/ops/change-requests', { title: 'Valid', description: 'Valid one', priority: 'P9' }),
      400,
    );
    expectError(
      await interviewer.post('/api/ops/change-requests', { title: 'Nope', description: 'Nope nope', priority: 'P1' }),
      403,
    );
    cr = okData(
      await founder.post('/api/ops/change-requests', {
        title: 'Dark mode',
        description: 'Add a dark theme to the portal',
        category: 'UI',
        priority: 'P2',
      }),
      201,
    );
    expectShape(cr, SHAPES.changeRequest, 'ChangeRequestDTO');
    expect(cr).toMatchObject({ status: 'PROPOSED', requestedByName: 'founder', category: 'UI' });
    const list = okData(await cofounder.get('/api/ops/change-requests'));
    expect(list.map((r: any) => r.id)).toContain(cr.id);
    expectError(await cand[0]!.get('/api/ops/change-requests'), 403);
  });

  it('walks change-request status transitions and refuses invalid ones', async () => {
    expectError(await founder.patch(`/api/ops/change-requests/${cr.id}`, { status: 'DEPLOYED' }), 409);
    expectError(await founder.patch(`/api/ops/change-requests/${cr.id}`, { assignedTo: ids[CANDIDATES[0]!] }), 400);
    expectError(await founder.patch(`/api/ops/change-requests/${cr.id}`, { priority: 'PX' }), 400);
    expectError(await founder.patch('/api/ops/change-requests/crq_missing', { status: 'TRIAGED' }), 404);
    const assigned = okData(
      await founder.patch(`/api/ops/change-requests/${cr.id}`, {
        assignedTo: ids[INTERVIEWER],
        devNotes: 'on it',
        priority: 'P1',
      }),
    );
    expect(assigned).toMatchObject({
      assignedTo: ids[INTERVIEWER],
      assignedToName: 'Ivy Interviewer',
      devNotes: 'on it',
      priority: 'P1',
    });
    for (const status of ['TRIAGED', 'IN_PROGRESS', 'IN_REVIEW', 'APPROVED', 'DEPLOYED']) {
      expect(okData(await cofounder.patch(`/api/ops/change-requests/${cr.id}`, { status })).status).toBe(status);
    }
    expectError(await founder.patch(`/api/ops/change-requests/${cr.id}`, { status: 'PROPOSED' }), 409);
  });

  it('schedules demos; interviewers see only their own', async () => {
    const start = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const end = new Date(Date.now() + 3 * 86_400_000 + 3_600_000).toISOString();
    const body = {
      title: 'Platform demo',
      presenterId: ids[INTERVIEWER],
      startUtc: start,
      endUtc: end,
      meetingLink: 'https://meet.example/abc',
      attendeeIds: [ids[COFOUNDER]],
    };
    expectError(
      await founder.post('/api/ops/demos', { ...body, startUtc: new Date(Date.now() - 3_600_000).toISOString() }),
      400,
    );
    expectError(await founder.post('/api/ops/demos', { ...body, meetingLink: 'javascript:alert(1)' }), 400);
    expectError(await founder.post('/api/ops/demos', { ...body, endUtc: start }), 400);
    expectError(await founder.post('/api/ops/demos', { ...body, presenterId: ids[CANDIDATES[0]!] }), 400);
    expectError(await founder.post('/api/ops/demos', { ...body, attendeeIds: [ids[CANDIDATES[0]!]] }), 400);
    expectError(await interviewer.post('/api/ops/demos', body), 403);
    demo = okData(await founder.post('/api/ops/demos', body), 201);
    expectShape(demo, SHAPES.demo, 'TechnicalDemoDTO');
    expect(demo).toMatchObject({
      status: 'SCHEDULED',
      presenterName: 'Ivy Interviewer',
      attendeeNames: ['Co Founder'],
    });

    expect(okData(await interviewer.get('/api/ops/demos')).map((d: any) => d.id)).toEqual([demo.id]);
    expect(okData(await interviewer2.get('/api/ops/demos'))).toEqual([]);
    expect(okData(await cofounder.get('/api/ops/demos')).map((d: any) => d.id)).toEqual([demo.id]);
    expectError(await cand[0]!.get('/api/ops/demos'), 403);
  });

  it('completes a demo once', async () => {
    expectError(await founder.patch(`/api/ops/demos/${demo.id}`, { status: 'SCHEDULED' }), 400);
    expectError(await interviewer.patch(`/api/ops/demos/${demo.id}`, { status: 'COMPLETED' }), 403);
    expectError(await founder.patch('/api/ops/demos/dmo_missing', { status: 'COMPLETED' }), 404);
    const done = okData(
      await founder.patch(`/api/ops/demos/${demo.id}`, { status: 'COMPLETED', summaryNotes: 'Went well' }),
    );
    expectShape(done, SHAPES.demo, 'TechnicalDemoDTO');
    expect(done).toMatchObject({ status: 'COMPLETED', summaryNotes: 'Went well' });
    expectError(await founder.patch(`/api/ops/demos/${demo.id}`, { status: 'CANCELLED' }), 409);
  });

  it('records an audit log readable by admins only', async () => {
    const log = okData(await cofounder.get('/api/users/audit'));
    for (const e of log) expectShape(e, SHAPES.audit, 'AuditEventDTO');
    const actions = new Set(log.map((e: any) => e.action));
    for (const a of [
      'user.founder_bootstrap',
      'auth.login',
      'users.invite',
      'users.updateStatus',
      'ownership.transfer',
      'bookings.create',
      'bookings.cancel',
      'bookings.reschedule',
      'switchRequests.review',
      'evaluations.publish',
      'changeRequests.update',
      'demos.create',
    ]) {
      expect(actions, `audit should contain ${a}`).toContain(a);
    }
    expectError(await interviewer.get('/api/users/audit'), 403);
    expectError(await cand[0]!.get('/api/users/audit'), 403);
  });
});

describe('notifications', () => {
  const nonOtp = async (address: string) => (await emailsTo(address)).filter((m) => !isOtpMail(m.subject));

  async function processAll(c: Client) {
    let total = { sent: 0, failed: 0, processed: 0 };
    for (let i = 0; i < 10; i++) {
      const r = okData(await c.post('/api/notifications/process'));
      total = { sent: total.sent + r.sent, failed: total.failed + r.failed, processed: total.processed + r.processed };
      if (r.processed === 0) break;
    }
    return total;
  }

  it('lists the queue (admin only)', async () => {
    const queue = okData(await founder.get('/api/notifications'));
    for (const n of queue) expectShape(n, SHAPES.notification, 'NotificationDTO');
    const pendingEmail = queue.filter((n: any) => n.channel === 'EMAIL' && n.status === 'PENDING');
    expect(pendingEmail.length).toBeGreaterThan(5);
    expect(queue.some((n: any) => n.template === 'user.invited' && n.recipientEmail === CANDIDATES[0])).toBe(true);
    expectError(await interviewer.get('/api/notifications'), 403);
    expectError(await cand[0]!.post('/api/notifications/process'), 403);
  });

  it('delivers every due email exactly once into the sink', async () => {
    const result = await processAll(founder);
    expect(result.failed).toBe(0);
    expect(result.sent).toBeGreaterThan(5);

    const queue = okData(await founder.get('/api/notifications'));
    // Invites revoked or moved to a new address were cancelled before delivery and never sent.
    const cancelled = queue.filter(
      (n: any) => n.status === 'DEAD_LETTER' && /^(Invite revoked|Superseded: email changed)$/.test(n.lastError),
    );
    expect(cancelled.length).toBeGreaterThan(0);
    for (const n of cancelled) expect(await nonOtp(n.recipientEmail)).toHaveLength(0);
    const email = queue.filter((n: any) => n.channel === 'EMAIL' && !cancelled.includes(n));
    expect(email.every((n: any) => n.status === 'SENT' && n.sentAt && n.attempts === 1)).toBe(true);
    // CALENDAR rows wait for a calendar integration and are not touched.
    expect(queue.filter((n: any) => n.channel === 'CALENDAR').every((n: any) => n.status === 'PENDING')).toBe(true);

    const byRecipient = new Map<string, number>();
    for (const n of email) byRecipient.set(n.recipientEmail, (byRecipient.get(n.recipientEmail) ?? 0) + 1);
    for (const [address, count] of byRecipient) {
      expect((await nonOtp(address)).length, `emails delivered to ${address}`).toBe(count);
    }
    const invite = (await nonOtp(CANDIDATES[0]!)).filter((m) => /invited/i.test(m.subject));
    expect(invite).toHaveLength(1);

    // Nothing is due any more: a second run sends nothing.
    const again = await processAll(cofounder);
    expect(again).toEqual({ sent: 0, failed: 0, processed: 0 });
  });

  it('marks failed deliveries FAILED, retries them on request, and sends once', async () => {
    const target = CANDIDATES[2]!;
    await setSinkFailure(target, true);
    try {
      okData(await founder.del(`/api/bookings/${ids.bk3}`, { reason: 'Admin cancelled' }));
      const r = await processAll(founder);
      expect(r).toMatchObject({ sent: 0, failed: 1 });
    } finally {
      await setSinkFailure(target, false);
    }
    const failed = okData(await founder.get('/api/notifications')).find(
      (n: any) => n.recipientEmail === target && n.template === 'booking.cancelled',
    );
    expect(failed).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(failed.lastError).toMatch(/500/);
    expect(failed.nextRetryAt).toBeTruthy();
    // Backoff: not due yet, so "deliver now" leaves it alone.
    expect(await processAll(founder)).toMatchObject({ sent: 0, processed: 0 });

    const sentOne = okData(await founder.get('/api/notifications')).find((n: any) => n.status === 'SENT');
    expectError(await founder.post(`/api/notifications/${sentOne.id}/retry`), 409);
    expectError(await founder.post('/api/notifications/ntf_missing/retry'), 404);
    expectError(await interviewer.post(`/api/notifications/${failed.id}/retry`), 403);

    const requeued = okData(await cofounder.post(`/api/notifications/${failed.id}/retry`));
    expectShape(requeued, SHAPES.notification, 'NotificationDTO');
    expect(requeued).toMatchObject({ status: 'PENDING', attempts: 0, nextRetryAt: null });
    const before = (await nonOtp(target)).length;
    expect(await processAll(founder)).toMatchObject({ sent: 1, failed: 0 });
    const cancelledMails = (await nonOtp(target)).filter((m) => /cancelled/i.test(m.subject));
    expect(cancelledMails).toHaveLength(1);
    expect((await nonOtp(target)).length).toBe(before + 1);
  });
});

describe('reports', () => {
  it('builds a report for an IST range (admin only)', async () => {
    const report = okData(await founder.post('/api/reports', { fromDateIst: PAST, toDateIst: S3 }));
    expectShape(report, SHAPES.report, 'ReportDTO');
    expect(Object.keys(report.bookingsByStatus).sort()).toEqual([
      'CANCELLED',
      'COMPLETED',
      'CONFIRMED',
      'NO_SHOW',
      'RESCHEDULED',
    ]);
    expect(Object.keys(report.attendance).sort()).toEqual(['EXCUSED', 'LATE', 'NO_SHOW', 'PENDING', 'PRESENT']);
    expect(Object.keys(report.outcomes).sort()).toEqual(['MAYBE', 'NEEDS_FOLLOWUP', 'NO', 'STRONG_YES', 'YES']);
    expect(report.totalBookings).toBeGreaterThanOrEqual(7);
    expect(report.bookingsByStatus.COMPLETED).toBe(1);
    expect(report.outcomes.YES).toBe(1);
    expect(report.averageScore).toBe(4);
    for (const i of report.interviewers) {
      expectShape(
        i,
        {
          interviewerId: 'string',
          name: 'string',
          assigned: 'number',
          completed: 'number',
          evaluated: 'number',
          averageScore: 'number|null',
        },
        'InterviewerActivity',
      );
    }
    expect(report.interviewers.find((i: any) => i.interviewerId === ids[INTERVIEWER])).toMatchObject({
      completed: 1,
      evaluated: 1,
    });

    expectError(await founder.post('/api/reports', { fromDateIst: S3, toDateIst: PAST }), 400);
    expectError(await founder.post('/api/reports', { fromDateIst: 'yesterday', toDateIst: S3 }), 400);
    expectError(await interviewer.post('/api/reports', { fromDateIst: PAST, toDateIst: S3 }), 403);
  });

  it('exports CSV-ready JSON for every kind, audited, without private notes', async () => {
    for (const kind of ['bookings', 'evaluations', 'interviewers']) {
      const out = okData(await cofounder.post('/api/reports/export', { fromDateIst: PAST, toDateIst: S3, kind }));
      expectShape(out, SHAPES.export, 'ExportDTO');
      expect(out.filename).toBe(`${kind}_${PAST}_${S3}.csv`);
      expect(out.rows.length).toBeGreaterThan(0);
      for (const row of out.rows) {
        expect(row).toHaveLength(out.headers.length);
        for (const cell of row) expect(['string', 'number']).toContain(typeof cell);
      }
      expect(JSON.stringify(out)).not.toContain('PRIVATE');
    }
    expectError(await founder.post('/api/reports/export', { fromDateIst: PAST, toDateIst: S3, kind: 'secrets' }), 400);
    expectError(
      await cand[0]!.post('/api/reports/export', { fromDateIst: PAST, toDateIst: S3, kind: 'bookings' }),
      403,
    );
    const log = okData(await founder.get('/api/users/audit'));
    const exports = log.filter((e: any) => e.action === 'reports.export');
    expect(exports.map((e: any) => e.entityId).sort()).toEqual(['bookings', 'evaluations', 'interviewers']);
  });
});

// ── RBAC matrix (docs/RBAC_MATRIX.md) ──────────────────────────────────────

const F: Role = 'FOUNDER';
const C: Role = 'CO_FOUNDER';
const I: Role = 'INTERVIEWER';
const D: Role = 'CANDIDATE';
const ALL: Role[] = [F, C, I, D];
const ADMINS: Role[] = [F, C];

interface RouteCase {
  method: string;
  path: string;
  permission: string;
  allowed: Role[];
}

// Bodies are `{}` (or nothing), so allowed roles fail validation instead of changing data.
const MATRIX: RouteCase[] = [
  { method: 'GET', path: '/api/users', permission: 'users.manage', allowed: ADMINS },
  { method: 'POST', path: '/api/users/invite', permission: 'users.manage', allowed: ADMINS },
  { method: 'PATCH', path: '/api/users/usr_x/role', permission: 'users.manage', allowed: ADMINS },
  { method: 'PATCH', path: '/api/users/usr_x/status', permission: 'users.manage', allowed: ADMINS },
  { method: 'POST', path: '/api/users/transfer-ownership', permission: 'ownership.manage', allowed: [F] },
  { method: 'PATCH', path: '/api/users/profile', permission: 'any authenticated', allowed: ALL },
  { method: 'PATCH', path: '/api/me/timezone', permission: 'any authenticated', allowed: ALL },
  { method: 'GET', path: '/api/users/audit', permission: 'audit.view', allowed: ADMINS },
  { method: 'GET', path: '/api/settings', permission: 'any authenticated', allowed: ALL },
  { method: 'PATCH', path: '/api/settings', permission: 'settings.manage', allowed: ADMINS },
  { method: 'GET', path: '/api/slots', permission: 'slots.view', allowed: ALL },
  { method: 'POST', path: '/api/slots/generate', permission: 'slots.manage', allowed: ADMINS },
  { method: 'PATCH', path: '/api/slots/slt_x', permission: 'slots.manage', allowed: ADMINS },
  { method: 'GET', path: '/api/bookings', permission: 'bookings.manage_all', allowed: ADMINS },
  { method: 'POST', path: '/api/bookings', permission: 'bookings.book_self', allowed: [F, C, D] },
  { method: 'GET', path: '/api/bookings/mine', permission: 'own', allowed: ALL },
  { method: 'DELETE', path: '/api/bookings/bkg_x', permission: 'own/admin', allowed: ALL },
  { method: 'POST', path: '/api/bookings/bkg_x/reschedule', permission: 'own/admin', allowed: ALL },
  { method: 'GET', path: '/api/bookings/results', permission: 'results.view_own', allowed: ALL },
  { method: 'GET', path: '/api/bookings/waitlist', permission: 'own', allowed: ALL },
  { method: 'POST', path: '/api/bookings/waitlist', permission: 'waitlist.join_self', allowed: [F, C, D] },
  { method: 'DELETE', path: '/api/bookings/waitlist/wtl_x', permission: 'own/admin', allowed: ALL },
  { method: 'GET', path: '/api/bookings/switch-requests', permission: 'own', allowed: ALL },
  { method: 'POST', path: '/api/bookings/switch-requests', permission: 'switch_requests.create', allowed: [F, C, D] },
  { method: 'DELETE', path: '/api/bookings/switch-requests/swr_x', permission: 'own/admin', allowed: ALL },
  { method: 'POST', path: '/api/admin/bookings', permission: 'bookings.manage_all', allowed: ADMINS },
  { method: 'POST', path: '/api/admin/bookings/bkg_x/assign', permission: 'bookings.manage_all', allowed: ADMINS },
  { method: 'GET', path: '/api/admin/waitlists', permission: 'waitlist.manage_all', allowed: ADMINS },
  { method: 'PATCH', path: '/api/admin/waitlists/wtl_x', permission: 'waitlist.manage_all', allowed: ADMINS },
  { method: 'GET', path: '/api/admin/switch-requests', permission: 'switch_requests.approve', allowed: ADMINS },
  {
    method: 'POST',
    path: '/api/admin/switch-requests/swr_x/review',
    permission: 'switch_requests.approve',
    allowed: ADMINS,
  },
  { method: 'GET', path: '/api/evaluations/assigned', permission: 'bookings.view_assigned', allowed: [F, C, I] },
  { method: 'POST', path: '/api/evaluations/attendance', permission: 'evaluations.submit', allowed: [F, C, I] },
  { method: 'GET', path: '/api/evaluations', permission: 'evaluations.view_private', allowed: [F, C, I] },
  { method: 'POST', path: '/api/evaluations', permission: 'evaluations.submit', allowed: [F, C, I] },
  { method: 'POST', path: '/api/evaluations/evl_x/publish', permission: 'evaluations.publish', allowed: ADMINS },
  { method: 'GET', path: '/api/ops/change-requests', permission: 'ops.cr_manage', allowed: ADMINS },
  { method: 'POST', path: '/api/ops/change-requests', permission: 'ops.cr_manage', allowed: ADMINS },
  { method: 'PATCH', path: '/api/ops/change-requests/crq_x', permission: 'ops.cr_manage', allowed: ADMINS },
  { method: 'GET', path: '/api/ops/demos', permission: 'ops.demos_manage (view assigned)', allowed: [F, C, I] },
  { method: 'POST', path: '/api/ops/demos', permission: 'ops.demos_manage (admin manages)', allowed: ADMINS },
  { method: 'PATCH', path: '/api/ops/demos/dmo_x', permission: 'ops.demos_manage (admin manages)', allowed: ADMINS },
  { method: 'GET', path: '/api/notifications', permission: 'notifications.manage', allowed: ADMINS },
  { method: 'POST', path: '/api/notifications/ntf_x/retry', permission: 'notifications.manage', allowed: ADMINS },
  { method: 'POST', path: '/api/notifications/process', permission: 'notifications.manage', allowed: ADMINS },
  { method: 'GET', path: '/api/ops/backups', permission: 'ops.backups_view', allowed: ADMINS },
  { method: 'POST', path: '/api/ops/backups', permission: 'ops.backups_run', allowed: [F] },
  { method: 'POST', path: '/api/reports', permission: 'reports.export', allowed: ADMINS },
  { method: 'POST', path: '/api/reports/export', permission: 'reports.export', allowed: ADMINS },
];

describe('RBAC matrix', () => {
  const clientFor = (role: Role): Client =>
    ({ FOUNDER: founder, CO_FOUNDER: cofounder, INTERVIEWER: interviewer, CANDIDATE: cand[0]! })[role];

  for (const route of MATRIX) {
    it(`${route.method} ${route.path} (${route.permission}): ${route.allowed.join(', ')}`, async () => {
      const failures: string[] = [];
      for (const role of ALL) {
        const body = route.method === 'GET' ? undefined : {};
        const res = await clientFor(role).req(route.method, route.path, body);
        const allowed = route.allowed.includes(role);
        if (res.status >= 500) failures.push(`${role}: ${res.status} ${JSON.stringify(res.body)}`);
        else if (allowed && (res.status === 401 || res.status === 403))
          failures.push(`${role} should be allowed, got ${res.status} ${res.body?.error?.code}`);
        else if (!allowed && res.status !== 403) failures.push(`${role} should be denied, got ${res.status}`);
      }
      expect(failures).toEqual([]);
    });
  }

  it('anonymous callers get 401 on every /api route', async () => {
    const anon = new Client();
    const bad: string[] = [];
    for (const route of MATRIX) {
      const res = await anon.req(route.method, route.path, route.method === 'GET' ? undefined : {});
      if (res.status !== 401) bad.push(`${route.method} ${route.path}: ${res.status}`);
    }
    expect(bad).toEqual([]);
  });
});

// ── Bad input never yields a 500 ───────────────────────────────────────────

const WRONG_TYPES = {
  email: 123,
  code: {},
  timezone: 5,
  fullName: {},
  role: [],
  status: 7,
  targetUserId: {},
  confirmEmail: 1,
  dateIst: 20261226,
  replaceOpenUnbooked: 'yes',
  capacity: {},
  label: [],
  slotId: {},
  idempotencyKey: {},
  topicNote: [],
  reason: 5,
  newSlotId: [],
  targetDateIst: 1,
  preferredSlotId: {},
  requesterBookingId: {},
  targetSlotId: {},
  candidateId: {},
  interviewerId: {},
  decision: 1,
  reviewNote: {},
  bookingId: {},
  attendance: {},
  scores: 'x',
  outcome: [],
  privateNotes: {},
  candidateFeedback: {},
  publish: 'true',
  title: {},
  description: [],
  category: 1,
  priority: {},
  assignedTo: {},
  devNotes: 1,
  qaNotes: [],
  presenterId: {},
  startUtc: {},
  endUtc: [],
  meetingLink: 1,
  attendeeIds: 'x',
  summaryNotes: {},
  fromDateIst: 1,
  toDateIst: {},
  kind: {},
};

const BAD_BODIES: Array<[string, { rawBody?: string; body?: unknown }]> = [
  ['malformed JSON', { rawBody: '{"oops":' }],
  ['null', { rawBody: 'null' }],
  ['array', { rawBody: '[1,2]' }],
  ['string', { rawBody: '"hello"' }],
  ['number', { rawBody: '42' }],
  ['empty object', { body: {} }],
  ['wrong field types', { body: WRONG_TYPES }],
];

describe('bad input yields 4xx, never 5xx', () => {
  it('on every mutating /api route, for unknown and real ids', async () => {
    const real: Record<string, string> = {
      usr_x: ids[CANDIDATES[1]!]!,
      slt_x: slotsS1[5].id,
      bkg_x: ids.bk2b!,
      wtl_x: ids.w3!,
      evl_x: 'evl_missing',
    };
    const failures: string[] = [];
    const routes = MATRIX.filter((r) => r.method !== 'GET');
    for (const route of routes) {
      const paths = [route.path];
      const realPath = Object.entries(real).reduce((p, [k, v]) => p.replace(k, v), route.path);
      if (realPath !== route.path) paths.push(realPath);
      for (const path of paths) {
        for (const [name, input] of BAD_BODIES) {
          if (route.path === '/api/notifications/process') continue;
          const res = await founder.req(route.method, path, input.body, { rawBody: input.rawBody });
          if (res.status >= 500)
            failures.push(
              `${route.method} ${path} [${name}] -> ${res.status} ${JSON.stringify(res.body?.error ?? res.body)}`,
            );
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('on the public auth routes', async () => {
    const failures: string[] = [];
    for (const path of ['/auth/request-otp', '/auth/verify-otp']) {
      for (const [name, input] of BAD_BODIES) {
        const res = await new Client().req('POST', path, input.body, { rawBody: input.rawBody });
        if (res.status >= 500) failures.push(`${path} [${name}] -> ${res.status} ${JSON.stringify(res.body)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('on GET routes with junk query strings', async () => {
    const failures: string[] = [];
    for (const path of [
      '/api/users?role=%00&status=%27&search=%25%27%22',
      '/api/slots?dateIst=%27%3B--',
      '/api/bookings?dateIst=not-a-date',
    ]) {
      const res = await founder.get(path);
      if (res.status >= 500) failures.push(`${path} -> ${res.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('returns JSON 404 for unknown routes', async () => {
    const res = await founder.get('/api/nope');
    expect(res.status).toBe(404);
  });
});

// Runs last: it adds a booking starting today, and the cron run delivers whatever is queued.
describe('booking emails and the 2-hour reminder (cron)', () => {
  const REMIND = 'remind@e2e.test';
  // "4–5 PM IST", "3:47–4:47 PM IST", "11:47 AM–12:47 PM IST", "11:30 PM–12:30 AM (+1) IST"
  const timeRe = /\d{1,2}(:\d{2})?( [AP]M)?–\d{1,2}(:\d{2})? [AP]M( \(\+1\))? IST/;

  it('emails the confirmation with the time, then reminds candidate and interviewer once', async () => {
    const user = okData(
      await founder.post('/api/users/invite', { email: REMIND, fullName: 'Rita Reminder', role: 'CANDIDATE' }),
      201,
    );
    // A slot starting in 90 minutes (inside the 120-minute reminder window).
    const start = new Date(Math.ceil((Date.now() + 90 * 60_000) / 60_000) * 60_000);
    const end = new Date(start.getTime() + 60 * 60_000);
    await localSql(
      `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count,
         slot_type, label, status, booking_deadline_utc)
       VALUES ('slt_e2e_remind', '${todayIst()}', '${start.toISOString()}', '${end.toISOString()}', 60, 15, 2, 0,
         'INTERVIEW', 'Reminder slot', 'OPEN', '${start.toISOString()}')`,
    );
    const booking = okData(
      await founder.post('/api/admin/bookings', { candidateId: user.id, slotId: 'slt_e2e_remind' }),
      201,
    );
    // Ivy works from London: her emails show IST and GMT.
    await localSql(`UPDATE users SET timezone = 'Europe/London' WHERE id = '${ids[INTERVIEWER]}'`);
    okData(await founder.post(`/api/admin/bookings/${booking.id}/assign`, { interviewerId: ids[INTERVIEWER] }));

    // Booked "now" means no reminder (the confirmation just went out): the cron run only delivers.
    await triggerCron();
    const confirmed = await waitForEmails(REMIND, (m) => /^Interview confirmed/.test(m.subject));
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]!.text).toContain('Hi Rita Reminder,');
    expect(confirmed[0]!.text).toMatch(timeRe);
    expect(confirmed[0]!.text).toContain('Duration: 60 minutes');
    expect(confirmed[0]!.html).toMatch(timeRe);
    const assigned = await waitForEmails(INTERVIEWER, (m) => /^Interview assigned: Rita Reminder/.test(m.subject));
    expect(assigned).toHaveLength(1);
    expect(assigned[0]!.text).toMatch(/Your time: .* GMT/);
    expect((await emailsTo(REMIND)).some((m) => /^Reminder/.test(m.subject))).toBe(false);

    // Pretend it was booked yesterday: the next cron run queues and sends the reminders.
    await localSql(
      `UPDATE bookings SET created_at = '${new Date(Date.now() - 86_400_000).toISOString()}' WHERE id = '${booking.id}'`,
    );
    await triggerCron();
    const isReminder = (m: { subject: string }) => /^Reminder:/.test(m.subject);
    const candReminder = await waitForEmails(REMIND, isReminder);
    expect(candReminder).toHaveLength(1);
    expect(candReminder[0]!.text).toMatch(/starts in about (1 hour|2 hours|\d+ minutes)/);
    expect(candReminder[0]!.text).toMatch(timeRe);
    const ivyReminder = await waitForEmails(INTERVIEWER, isReminder);
    expect(ivyReminder).toHaveLength(1);
    expect(ivyReminder[0]!.subject).toMatch(/Rita Reminder/);

    // Another cron run sends nothing new.
    await triggerCron();
    await new Promise((r) => setTimeout(r, 1500));
    expect((await emailsTo(REMIND)).filter(isReminder)).toHaveLength(1);
    expect((await emailsTo(INTERVIEWER)).filter(isReminder)).toHaveLength(1);
  });
});

// Last, so the bookings it moves change nothing that the sections above count.
describe('peer slot swaps (docs/SLOT_SWAPS.md)', () => {
  it('asks the holder of a booked slot; the holder accepts and the two bookings trade slots', async () => {
    // cand4 (cand[3]) holds ids.s2slot since the waitlist section; cand3 (cand[2]) has no booking left.
    const s2 = interviewSlots(okData(await founder.get(`/api/slots?dateIst=${S2}`)));
    const held = s2.find((s: any) => s.id === ids.s2slot);
    expect(held).toMatchObject({ status: 'FULL', bookedCount: 1, availableSeats: 0 });
    const free = s2.find((s: any) => s.id !== ids.s2slot && s.status === 'OPEN');
    expectError(
      await cand[2]!.post('/api/bookings', { slotId: ids.s2slot, idempotencyKey: 'e2e-swap-full' }),
      409,
      'SLOT_FULL',
    );
    const own = okData(await cand[2]!.post('/api/bookings', { slotId: free.id, idempotencyKey: 'e2e-swap-a' }), 201);

    // The slot list shows who holds it by @username only.
    const seen = okData(await cand[2]!.get(`/api/slots?dateIst=${S2}`)).find((s: any) => s.id === ids.s2slot);
    expect(seen).toMatchObject({ heldByMe: false });
    expect(typeof seen.holderName).toBe('string');
    expect(JSON.stringify(seen)).not.toContain(CANDIDATES[3]!);

    const body = { requesterBookingId: own.id, targetSlotId: ids.s2slot, reason: 'Exam that morning', kind: 'SWAP' };
    const swap = okData(await cand[2]!.post('/api/bookings/switch-requests', body), 201);
    expectShape(swap, SHAPES.switchRequest, 'SlotSwitchRequestDTO(swap)');
    const times = {
      currentSlotStartUtc: free.startUtc,
      currentSlotEndUtc: free.endUtc,
      targetSlotStartUtc: held.startUtc,
      targetSlotEndUtc: held.endUtc,
    };
    expect(swap).toMatchObject({ kind: 'SWAP', status: 'PENDING', ...times });
    expectError(await cand[2]!.post('/api/bookings/switch-requests', body), 409);

    // The holder sees it, with both times and without the requester's ids.
    const incoming = okData(await cand[3]!.get('/api/bookings/switch-requests/incoming'));
    expect(incoming.map((r: any) => r.id)).toEqual([swap.id]);
    expect(incoming[0]).toMatchObject({ requesterId: '', requesterBookingId: '', reason: body.reason, ...times });
    expect(okData(await cand[2]!.get('/api/bookings/switch-requests/incoming'))).toEqual([]);
    expectError(await cand[2]!.post(`/api/bookings/switch-requests/${swap.id}/respond`, { decision: 'ACCEPT' }), 403);
    expectError(await founder.post(`/api/admin/switch-requests/${swap.id}/review`, { decision: 'APPROVE' }), 409);

    const accepted = okData(
      await cand[3]!.post(`/api/bookings/switch-requests/${swap.id}/respond`, { decision: 'ACCEPT' }),
    );
    expect(accepted).toMatchObject({ id: swap.id, status: 'APPROVED' });
    expectError(await cand[3]!.post(`/api/bookings/switch-requests/${swap.id}/respond`, { decision: 'ACCEPT' }), 409);

    const requesterNow = okData(await cand[2]!.get('/api/bookings/mine')).find((b: any) => b.status === 'CONFIRMED');
    expect(requesterNow).toMatchObject({ slotId: ids.s2slot, rescheduledFromId: own.id });
    const holderNow = okData(await cand[3]!.get('/api/bookings/mine')).find((b: any) => b.status === 'CONFIRMED');
    expect(holderNow).toMatchObject({ slotId: free.id });
    const after = interviewSlots(okData(await founder.get(`/api/slots?dateIst=${S2}`)));
    for (const id of [ids.s2slot, free.id]) {
      expect(after.find((s: any) => s.id === id)).toMatchObject({ status: 'FULL', bookedCount: 1 });
    }
  });
});

it('targets the local Worker only', () => {
  expect(BASE).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
});
