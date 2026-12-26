import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';
import { getDb } from '../db/drizzle';
import { executeMerge, planMerge } from '../services/merge';
import type { MergePreviewDTO, MergeResultDTO } from '../../../shared/merge';

const SECRET = 'test-session-secret-at-least-32-chars';
const APP_URL = 'https://app.example.com';
const ENV = { APP_URL } as never;
const KEEP = TEST_IDS.CANDIDATE_ID; // candidate@test.com
const DUP = 'usr_candidt0002';
const DUP_EMAIL = 'cand.alt@test.com';
const COFOUNDER = 'usr_cofound0001';
const FOUNDER2 = 'usr_founder0002';
const SLOT1 = 'slt_test000001';
const SLOT2 = 'slt_test000002';

// Mail (Resend) and the Google token endpoint.
const sentMail: string[] = [];
let googleClaims: Record<string, unknown> = {};
function b64url(s: string) {
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      const token = `${b64url('{"alg":"RS256","kid":"k"}')}.${b64url(JSON.stringify(googleClaims))}.sig`;
      return new Response(JSON.stringify({ id_token: token, access_token: 'x' }), { status: 200 });
    }
    sentMail.push(String(init?.body ?? ''));
    return new Response(JSON.stringify({ id: 'mock' }), { status: 200 });
  }),
);

type Body<T> = {
  ok: boolean;
  data: T;
  error?: { code: string; message: string; details?: { preview: MergePreviewDTO } };
};

let t: Awaited<ReturnType<typeof createTestDb>>;
let app: ReturnType<typeof createTestApp>;
let founder: string;

const req = (token: string, path: string, method = 'GET', body?: unknown) =>
  app.request(authedRequest(path, token, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
const json = async <T>(res: Response) => (await res.json()) as Body<T>;
const exec = (sqlText: string, ...binds: unknown[]) =>
  t.db
    .prepare(sqlText)
    .bind(...binds)
    .run();
const one = <T = Record<string, unknown>>(sqlText: string, ...binds: unknown[]) =>
  t.db
    .prepare(sqlText)
    .bind(...binds)
    .first<T>();
const all = async <T = Record<string, unknown>>(sqlText: string, ...binds: unknown[]) =>
  (
    await t.db
      .prepare(sqlText)
      .bind(...binds)
      .all<T>()
  ).results;

async function addUser(id: string, email: string, role: string, status = 'ACTIVE', name = 'Some Person') {
  await exec(
    `INSERT INTO users (id, email, full_name, role, email_verified, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    id,
    email,
    name,
    role,
    status,
  );
}
let seq = 0;
async function book(candidateId: string, slotId: string, status = 'CONFIRMED') {
  const id = `bkg_t${++seq}`;
  await exec(
    `INSERT INTO bookings (id, slot_id, candidate_id, status, idempotency_key) VALUES (?, ?, ?, ?, ?)`,
    id,
    slotId,
    candidateId,
    status,
    `idem_${id}`,
  );
  return id;
}
const setLimit = (n: number) =>
  exec(
    `INSERT INTO system_settings (key, value, updated_by) VALUES ('maxActiveBookingsPerCandidate', ?, 'test')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    String(n),
  );
const preview = async (keep = KEEP, remove = DUP, token = founder) =>
  req(token, `/api/users/merge/preview?keep=${keep}&remove=${remove}`);
const previewData = async (keep = KEEP, remove = DUP) =>
  (await json<MergePreviewDTO>(await preview(keep, remove))).data;
async function merge(extra: Record<string, unknown> = {}, keep = KEEP, remove = DUP) {
  const p = await previewData(keep, remove);
  return req(founder, '/api/users/merge', 'POST', {
    keepId: keep,
    removeId: remove,
    confirmEmail: p.remove.user.email,
    keepVersion: p.keep.version,
    removeVersion: p.remove.version,
    ...extra,
  });
}
/** booked_count must always equal the seat-holding bookings (triggers own it). */
async function expectCountersConsistent() {
  const rows = await all<{ id: string; booked_count: number; seats: number }>(`
    SELECT s.id, s.booked_count,
      (SELECT COUNT(*) FROM bookings b WHERE b.slot_id = s.id AND b.status NOT IN ('CANCELLED','RESCHEDULED')) AS seats
    FROM interview_slots s`);
  for (const r of rows) expect(r.booked_count, r.id).toBe(r.seats);
}

beforeEach(async () => {
  sentMail.length = 0;
  t = await createTestDb();
  app = createTestApp(t.db);
  await seedTestData(t.db);
  await addUser(DUP, DUP_EMAIL, 'CANDIDATE', 'ACTIVE', 'Test Candidate (alt)');
  await addUser(COFOUNDER, 'co@test.com', 'CO_FOUNDER');
  founder = await insertSession(t.db, TEST_IDS.FOUNDER_ID, SECRET);
});
afterEach(() => t.close());

describe('account merge: permissions and guards', () => {
  it('is Founder only (co-founders, interviewers and candidates get 403)', async () => {
    for (const id of [COFOUNDER, TEST_IDS.INTERVIEWER_ID, TEST_IDS.CANDIDATE_ID]) {
      const token = await insertSession(t.db, id, SECRET);
      expect((await preview(KEEP, DUP, token)).status).toBe(403);
      const res = await req(token, '/api/users/merge', 'POST', { keepId: KEEP, removeId: DUP });
      expect(res.status).toBe(403);
    }
  });

  it('refuses merging an account into itself', async () => {
    const p = await previewData(KEEP, KEEP);
    expect(p.canMerge).toBe(false);
    expect(p.blockers.map((b) => b.code)).toContain('SAME_ACCOUNT');
    const res = await merge({}, KEEP, KEEP);
    expect(res.status).toBe(409);
  });

  it('never merges a Founder away, nor the signed-in account', async () => {
    await addUser(FOUNDER2, 'founder2@test.com', 'FOUNDER');
    const p = await previewData(FOUNDER2, TEST_IDS.FOUNDER_ID);
    expect(p.blockers.map((b) => b.code)).toEqual(expect.arrayContaining(['FOUNDER', 'ACTOR_IS_DUPLICATE']));
    expect((await merge({}, FOUNDER2, TEST_IDS.FOUNDER_ID)).status).toBe(409);
    expect(
      (await one('SELECT merged_into_id FROM users WHERE id = ?', TEST_IDS.FOUNDER_ID))!.merged_into_id,
    ).toBeNull();
  });

  it('requires the same role', async () => {
    const p = await previewData(KEEP, TEST_IDS.INTERVIEWER_ID);
    expect(p.blockers.map((b) => b.code)).toEqual(['ROLE_MISMATCH']);
    expect((await merge({}, KEEP, TEST_IDS.INTERVIEWER_ID)).status).toBe(409);
  });

  it('404s an unknown account and 400s a bad id', async () => {
    expect((await preview(KEEP, 'usr_nobody')).status).toBe(404);
    expect((await preview(KEEP, 'x;drop')).status).toBe(400);
  });

  it('requires the duplicate email typed exactly and the preview versions', async () => {
    const p = await previewData();
    const base = { keepId: KEEP, removeId: DUP, keepVersion: p.keep.version, removeVersion: p.remove.version };
    const wrong = await req(founder, '/api/users/merge', 'POST', { ...base, confirmEmail: 'candidate@test.com' });
    expect(wrong.status).toBe(400);
    expect((await json(wrong)).error!.message).toContain(DUP_EMAIL);
    const noVersion = await req(founder, '/api/users/merge', 'POST', {
      ...base,
      keepVersion: '',
      confirmEmail: DUP_EMAIL,
    });
    expect(noVersion.status).toBe(400);
    const caseInsensitive = await req(founder, '/api/users/merge', 'POST', {
      ...base,
      confirmEmail: '  CAND.ALT@test.com ',
    });
    expect(caseInsensitive.status).toBe(200);
  });

  it('rejects unknown profile choice fields', async () => {
    const res = await merge({ profileChoices: { password: 'remove' } });
    expect(res.status).toBe(400);
  });
});

describe('account merge: what moves', () => {
  it('moves bookings, keeps counters right and retires the duplicate with a tombstone email', async () => {
    await setLimit(5);
    const keepB = await book(KEEP, SLOT1);
    const dupSame = await book(DUP, SLOT1); // same slot as the kept account: cancelled
    const dupOther = await book(DUP, SLOT2); // moves
    await setLimit(2);
    await expectCountersConsistent();

    const p = await previewData();
    expect(p.canMerge).toBe(true);
    expect(p.conflicts.find((c) => c.kind === 'BOOKING_SAME_SLOT')?.entityId).toBe(dupSame);
    expect(p.moves.find((m) => m.key === 'bookings.candidate_id')?.count).toBe(2);
    expect(p.signInEmailsAfter).toEqual(['candidate@test.com', DUP_EMAIL]);

    const res = await merge();
    expect(res.status).toBe(200);
    const result = (await json<MergeResultDTO>(res)).data;
    expect(result.removedEmail).toBe(DUP_EMAIL);
    expect(result.signInEmails).toEqual(['candidate@test.com', DUP_EMAIL]);

    const rows = await all<{ id: string; candidate_id: string; status: string }>(
      'SELECT id, candidate_id, status FROM bookings ORDER BY id',
    );
    expect(rows.every((r) => r.candidate_id === KEEP)).toBe(true);
    expect(rows.find((r) => r.id === keepB)!.status).toBe('CONFIRMED');
    expect(rows.find((r) => r.id === dupSame)!.status).toBe('CANCELLED');
    expect(rows.find((r) => r.id === dupOther)!.status).toBe('CONFIRMED');
    await expectCountersConsistent();
    expect(
      (await one<{ booked_count: number }>('SELECT booked_count FROM interview_slots WHERE id = ?', SLOT1))!
        .booked_count,
    ).toBe(1);

    const dup = (await one<Record<string, unknown>>('SELECT * FROM users WHERE id = ?', DUP))!;
    expect(dup.status).toBe('SUSPENDED');
    expect(dup.merged_into_id).toBe(KEEP);
    expect(dup.merged_at).toBeTruthy();
    expect(dup.email).toBe(`merged+${DUP}@invalid.local`);
    const alias = await one('SELECT * FROM user_email_aliases WHERE email = ?', DUP_EMAIL);
    expect(alias).toMatchObject({ user_id: KEEP, source_user_id: DUP, created_by: TEST_IDS.FOUNDER_ID });
    expect(await one('SELECT keep_id, remove_id FROM account_merges')).toEqual({ keep_id: KEEP, remove_id: DUP });
  });

  it('cancels a same-time booking in a different slot', async () => {
    const d = await one<{ date_ist: string; start_utc: string }>(
      'SELECT date_ist, start_utc FROM interview_slots WHERE id = ?',
      SLOT1,
    );
    const start = new Date(Date.parse(d!.start_utc) + 30 * 60_000).toISOString();
    const end = new Date(Date.parse(d!.start_utc) + 90 * 60_000).toISOString();
    await exec(
      `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, capacity, slot_type, label, booking_deadline_utc)
       VALUES ('slt_overlap01', ?, ?, ?, 60, 2, 'INTERVIEW', 'Overlap', ?)`,
      d!.date_ist,
      start,
      end,
      start,
    );
    await setLimit(5);
    await book(KEEP, SLOT1);
    const clash = await book(DUP, 'slt_overlap01');
    const p = await previewData();
    expect(p.conflicts.map((c) => [c.kind, c.entityId])).toContainEqual(['BOOKING_SAME_TIME', clash]);
    expect((await merge()).status).toBe(200);
    expect((await one('SELECT status FROM bookings WHERE id = ?', clash))!.status).toBe('CANCELLED');
    await expectCountersConsistent();
  });

  it('respects the active-booking limit: the duplicate bookings over the limit are cancelled', async () => {
    await setLimit(1);
    await book(KEEP, SLOT1);
    const extra = await book(DUP, SLOT2);
    const p = await previewData();
    expect(p.conflicts.map((c) => [c.kind, c.entityId])).toContainEqual(['BOOKING_LIMIT', extra]);
    expect((await merge()).status).toBe(200);
    const active = await one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM bookings WHERE candidate_id = ? AND status = 'CONFIRMED'`,
      KEEP,
    );
    expect(active!.n).toBe(1);
    await expectCountersConsistent();
  });

  it('closes open switch requests on a cancelled booking and cancels a duplicate waitlist entry', async () => {
    await setLimit(5);
    await book(KEEP, SLOT1);
    const dupSame = await book(DUP, SLOT1);
    await exec(
      `INSERT INTO slot_switch_requests (id, requester_booking_id, requester_id, target_slot_id, status) VALUES ('ssr_1', ?, ?, ?, 'PENDING')`,
      dupSame,
      DUP,
      SLOT2,
    );
    const date = (await one<{ date_ist: string }>('SELECT date_ist FROM interview_slots WHERE id = ?', SLOT1))!
      .date_ist;
    await exec(
      `INSERT INTO waitlists (id, candidate_id, target_date_ist, position) VALUES ('wl_k', ?, ?, 1)`,
      KEEP,
      date,
    );
    await exec(
      `INSERT INTO waitlists (id, candidate_id, target_date_ist, position) VALUES ('wl_d', ?, ?, 2)`,
      DUP,
      date,
    );
    expect((await merge()).status).toBe(200);
    expect(await one('SELECT status, requester_id FROM slot_switch_requests WHERE id = ?', 'ssr_1')).toEqual({
      status: 'CANCELLED',
      requester_id: KEEP,
    });
    expect((await one('SELECT status FROM waitlists WHERE id = ?', 'wl_k'))!.status).toBe('WAITING');
    expect(await one('SELECT status, candidate_id FROM waitlists WHERE id = ?', 'wl_d')).toEqual({
      status: 'CANCELLED',
      candidate_id: KEEP,
    });
  });

  it('merges profiles: primary wins, empty fields filled from the duplicate, admin choices honoured', async () => {
    await exec(
      `INSERT INTO user_profiles (user_id, headline, bio, location) VALUES (?, 'Keep headline', '', '')`,
      KEEP,
    );
    await exec(
      `INSERT INTO user_profiles (user_id, headline, bio, location, skills) VALUES (?, 'Dup headline', 'Dup bio', 'Pune', '[{"name":"Go","level":"EXPERT"}]')`,
      DUP,
    );
    const p = await previewData();
    const byField = Object.fromEntries(p.profile.fields.map((f) => [f.field, f]));
    expect(byField.headline).toMatchObject({
      keepValue: 'Keep headline',
      removeValue: 'Dup headline',
      defaultChoice: 'keep',
    });
    expect(byField.bio).toMatchObject({ defaultChoice: 'remove', differs: true });
    expect(byField.skills!.removeValue).toContain('Go');

    expect((await merge({ profileChoices: { location: 'keep', headline: 'remove' } })).status).toBe(200);
    const merged = await one<Record<string, unknown>>('SELECT * FROM user_profiles WHERE user_id = ?', KEEP);
    expect(merged).toMatchObject({ headline: 'Dup headline', bio: 'Dup bio', location: '' });
    expect(JSON.parse(String(merged!.skills))).toEqual([{ name: 'Go', level: 'EXPERT' }]);
    expect(await one('SELECT * FROM user_profiles WHERE user_id = ?', DUP)).toBeNull();
  });

  it("moves the duplicate's profile when the primary has none", async () => {
    await exec(`INSERT INTO user_profiles (user_id, headline) VALUES (?, 'Only dup')`, DUP);
    expect((await merge()).status).toBe(200);
    expect((await one('SELECT headline FROM user_profiles WHERE user_id = ?', KEEP))!.headline).toBe('Only dup');
  });

  it('revokes only the duplicate sessions and deletes its pending sign-in codes', async () => {
    const keepToken = await insertSession(t.db, KEEP, SECRET);
    const dupToken = await insertSession(t.db, DUP, SECRET);
    await exec(
      `INSERT INTO auth_challenges (id, email, code_hash, expires_at) VALUES ('ch_1', ?, 'x', '2999-01-01T00:00:00.000Z')`,
      DUP_EMAIL,
    );
    const res = await merge();
    expect((await json<MergeResultDTO>(res)).data.sessionsRevoked).toBe(1);
    expect((await req(dupToken, '/api/me/profile')).status).toBeGreaterThanOrEqual(401);
    expect((await req(keepToken, '/api/me/profile')).status).toBe(200);
    expect(await one('SELECT id FROM auth_challenges WHERE id = ?', 'ch_1')).toBeNull();
  });

  it('moves staff data: slot assignments (deduplicated), scorecards, demos and change requests', async () => {
    const IV2 = 'usr_intervw0002';
    await addUser(IV2, 'iv.alt@test.com', 'INTERVIEWER');
    const IV = TEST_IDS.INTERVIEWER_ID;
    await exec(
      `INSERT INTO slot_interviewers (slot_id, interviewer_id) VALUES (?, ?), (?, ?), (?, ?)`,
      SLOT1,
      IV,
      SLOT1,
      IV2,
      SLOT2,
      IV2,
    );
    const b = await book(KEEP, SLOT1);
    await exec(`UPDATE bookings SET interviewer_id = ? WHERE id = ?`, IV2, b);
    await exec(`INSERT INTO evaluations (id, booking_id, interviewer_id, outcome) VALUES ('ev1', ?, ?, 'YES')`, b, IV2);
    await exec(
      `INSERT INTO technical_demos (id, title, presenter_id, start_utc, end_utc, attendee_ids) VALUES ('dm1', 'Demo', ?, 'a', 'b', ?)`,
      IV2,
      JSON.stringify([IV, IV2]),
    );
    await exec(
      `INSERT INTO change_requests (id, title, requested_by, assigned_to) VALUES ('cr1', 'CR', ?, ?)`,
      IV2,
      IV2,
    );

    const p = await previewData(IV, IV2);
    expect(p.conflicts.map((c) => c.kind)).toContain('SLOT_ASSIGNMENT_DUPLICATE');
    expect((await merge({}, IV, IV2)).status).toBe(200);

    expect(await all('SELECT slot_id, interviewer_id FROM slot_interviewers ORDER BY slot_id')).toEqual([
      { slot_id: SLOT1, interviewer_id: IV },
      { slot_id: SLOT2, interviewer_id: IV },
    ]);
    expect((await one('SELECT interviewer_id FROM bookings WHERE id = ?', b))!.interviewer_id).toBe(IV);
    expect((await one('SELECT interviewer_id FROM evaluations WHERE id = ?', 'ev1'))!.interviewer_id).toBe(IV);
    const demo = (await one<{ presenter_id: string; attendee_ids: string }>(
      'SELECT * FROM technical_demos WHERE id = ?',
      'dm1',
    ))!;
    expect(demo.presenter_id).toBe(IV);
    expect(JSON.parse(demo.attendee_ids)).toEqual([IV]);
    expect(await one('SELECT requested_by, assigned_to FROM change_requests WHERE id = ?', 'cr1')).toEqual({
      requested_by: IV,
      assigned_to: IV,
    });
  });

  it('blocks when both accounts scored the same interview', async () => {
    const IV2 = 'usr_intervw0002';
    await addUser(IV2, 'iv.alt@test.com', 'INTERVIEWER');
    const b = await book(KEEP, SLOT1);
    await exec(
      `INSERT INTO evaluations (id, booking_id, interviewer_id, outcome) VALUES ('e1', ?, ?, 'YES'), ('e2', ?, ?, 'NO')`,
      b,
      TEST_IDS.INTERVIEWER_ID,
      b,
      IV2,
    );
    const p = await previewData(TEST_IDS.INTERVIEWER_ID, IV2);
    expect(p.blockers.map((x) => x.code)).toEqual(['EVALUATION_SAME_BOOKING']);
  });
});

describe('account merge: sign-in with the old email', () => {
  it('OTP with the old address signs in to the primary account', async () => {
    expect((await merge()).status).toBe(200);
    const r1 = await app.request('/auth/request-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ email: 'Cand.Alt@test.com' }),
    });
    expect(r1.status).toBe(200);
    const code = /(\d{6})/.exec(sentMail.at(-1) ?? '')?.[1];
    expect(code).toBeTruthy();
    const r2 = await app.request('/auth/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ email: DUP_EMAIL, code, timezone: 'Asia/Kolkata' }),
    });
    const body = await json<{ user: { id: string; email: string } }>(r2);
    expect(body.ok).toBe(true);
    expect(body.data.user).toMatchObject({ id: KEEP, email: 'candidate@test.com' });
  });

  it('Google with the old address signs in to the primary account', async () => {
    expect((await merge()).status).toBe(200);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const start = await app.request('/auth/google', {}, ENV);
    const location = new URL(start.headers.get('Location')!);
    const cookie = /oauth_state=([^;]+)/.exec(start.headers.get('Set-Cookie') ?? '')![1]!;
    const now = Math.floor(Date.now() / 1000);
    googleClaims = {
      iss: 'https://accounts.google.com',
      aud: 'test-client-id',
      sub: '42',
      email: DUP_EMAIL,
      email_verified: true,
      name: 'Alt',
      nonce: location.searchParams.get('nonce'),
      iat: now,
      exp: now + 3600,
    };
    const res = await app.request(
      `/auth/callback?code=abc&state=${location.searchParams.get('state')}`,
      { headers: { Cookie: `oauth_state=${cookie}` } },
      ENV,
    );
    expect(res.headers.get('Location')).toBe(`${APP_URL}/#/`);
    const session = await one<{ user_id: string }>(
      'SELECT user_id FROM sessions ORDER BY created_at DESC, rowid DESC LIMIT 1',
    );
    expect(session!.user_id).toBe(KEEP);
  });

  it('the old address cannot be invited or given to another account, and the tombstone stays unusable', async () => {
    expect((await merge()).status).toBe(200);
    const inv = await req(founder, '/api/users/invite', 'POST', {
      email: DUP_EMAIL,
      fullName: 'New Person',
      role: 'CANDIDATE',
    });
    expect(inv.status).toBe(409);
    expect((await json(inv)).error!.message).toContain('sign-in address');
    const edit = await req(founder, `/api/users/${TEST_IDS.INTERVIEWER_ID}/details`, 'PATCH', {
      email: 'CAND.ALT@test.com',
    });
    expect(edit.status).toBe(409);
    // The database refuses it too (case-insensitive), whatever path writes it.
    await expect(
      exec(`INSERT INTO users (id, email, full_name, role) VALUES ('usr_x1', 'CAND.ALT@TEST.COM', 'X', 'CANDIDATE')`),
    ).rejects.toThrow(/EMAIL_IS_ALIAS/);
    // The kept account can be merged again later; the freed real address is no longer on any users row.
    expect(await one('SELECT id FROM users WHERE email = ?', DUP_EMAIL)).toBeNull();
  });
});

describe('account merge: concurrency', () => {
  it('409 with a fresh preview when an account changed since the preview', async () => {
    const p = await previewData();
    await req(founder, `/api/users/${KEEP}/details`, 'PATCH', { fullName: 'Renamed Meanwhile' });
    const res = await req(founder, '/api/users/merge', 'POST', {
      keepId: KEEP,
      removeId: DUP,
      confirmEmail: DUP_EMAIL,
      keepVersion: p.keep.version,
      removeVersion: p.remove.version,
    });
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.error!.code).toBe('CONFLICT');
    expect(body.error!.details!.preview.keep.user.fullName).toBe('Renamed Meanwhile');
    expect(body.error!.details!.preview.keep.version).not.toBe(p.keep.version);
    expect((await one('SELECT merged_into_id FROM users WHERE id = ?', DUP))!.merged_into_id).toBeNull();
  });

  it('two merges at once involving the same account: exactly one succeeds', async () => {
    const OTHER = 'usr_candidt0003';
    await addUser(OTHER, 'cand.third@test.com', 'CANDIDATE');
    const p1 = await previewData(KEEP, DUP);
    const p2 = await previewData(OTHER, DUP);
    const [a, b] = await Promise.all([
      req(founder, '/api/users/merge', 'POST', {
        keepId: KEEP,
        removeId: DUP,
        confirmEmail: DUP_EMAIL,
        keepVersion: p1.keep.version,
        removeVersion: p1.remove.version,
      }),
      req(founder, '/api/users/merge', 'POST', {
        keepId: OTHER,
        removeId: DUP,
        confirmEmail: DUP_EMAIL,
        keepVersion: p2.keep.version,
        removeVersion: p2.remove.version,
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await one<{ n: number }>('SELECT COUNT(*) AS n FROM account_merges'))!.n).toBe(1);
  });

  it('the batch guard rolls everything back when a plan went stale between planning and running', async () => {
    await setLimit(5);
    const bk = await book(DUP, SLOT2);
    const db = getDb(t.db);
    const actor = {
      id: TEST_IDS.FOUNDER_ID,
      email: 'founder@test.com',
      fullName: 'F',
      role: 'FOUNDER' as const,
      status: 'ACTIVE' as const,
      timezone: 'UTC',
    };
    const plan = await planMerge(db, actor, KEEP, DUP);
    await exec(`UPDATE users SET updated_at = '2030-01-01T00:00:00.000Z' WHERE id = ?`, DUP);
    await expect(
      executeMerge(db, t.db, actor, plan, {
        keepVersion: plan.keep.updatedAt,
        removeVersion: plan.remove.updatedAt,
        profileChoices: {},
      }),
    ).rejects.toThrow();
    expect((await one('SELECT candidate_id FROM bookings WHERE id = ?', bk))!.candidate_id).toBe(DUP);
    expect(await one('SELECT * FROM account_merges')).toBeNull();
    expect(await one('SELECT * FROM user_email_aliases')).toBeNull();
  });
});

describe('account merge: lists, reports and audit', () => {
  it('hides merged accounts from lists, search and counts unless showMerged=1', async () => {
    expect((await merge()).status).toBe(200);
    type Page = { items: Array<{ id: string; mergedIntoId?: string }>; total: number; counts: { total: number } };
    const page = (await json<Page>(await req(founder, '/api/users/search?pageSize=100'))).data;
    expect(page.items.map((u) => u.id)).not.toContain(DUP);
    expect(page.counts.total).toBe(page.total);
    const flat = (await json<Array<{ id: string }>>(await req(founder, '/api/users'))).data;
    expect(flat.map((u) => u.id)).not.toContain(DUP);
    const search = (await json<Page>(await req(founder, '/api/users/search?search=alt'))).data;
    expect(search.total).toBe(0);
    const withMerged = (await json<Page>(await req(founder, '/api/users/search?pageSize=100&showMerged=1'))).data;
    const merged = withMerged.items.find((u) => u.id === DUP);
    expect(merged?.mergedIntoId).toBe(KEEP);
    expect(withMerged.counts.total).toBe(page.counts.total + 1);
  });

  it('reports count the moved bookings under the primary account', async () => {
    await setLimit(5);
    await book(DUP, SLOT2, 'COMPLETED');
    expect((await merge()).status).toBe(200);
    const rows = await all<{ candidate_id: string }>('SELECT candidate_id FROM bookings');
    expect(rows.map((r) => r.candidate_id)).toEqual([KEEP]);
  });

  it('a merged account can no longer be changed (no reactivation, role or email change)', async () => {
    expect((await merge()).status).toBe(200);
    expect((await req(founder, `/api/users/${DUP}/status`, 'PATCH', { status: 'ACTIVE' })).status).toBe(409);
    expect((await req(founder, `/api/users/${DUP}/role`, 'PATCH', { role: 'INTERVIEWER' })).status).toBe(409);
    expect((await req(founder, `/api/users/${DUP}/details`, 'PATCH', { email: 'new@test.com' })).status).toBe(409);
    expect((await merge({}, KEEP, DUP)).status).toBe(409); // already merged
  });

  it('writes a CRITICAL users.merge entry on both accounts, with counts and conflicts', async () => {
    await setLimit(5);
    await book(KEEP, SLOT1);
    await book(DUP, SLOT1);
    expect((await merge()).status).toBe(200);
    const rows = await all<{ entity_id: string; severity: string; diff_sanitized: string; summary: string }>(
      `SELECT entity_id, severity, diff_sanitized, summary FROM audit_logs WHERE action = 'users.merge' ORDER BY entity_id`,
    );
    expect(rows.map((r) => r.entity_id).sort()).toEqual([KEEP, DUP].sort());
    expect(rows.every((r) => r.severity === 'CRITICAL')).toBe(true);
    const diff = JSON.parse(rows[0]!.diff_sanitized) as Record<string, unknown>;
    expect(diff).toMatchObject({
      moved: { 'bookings.candidate_id': 1 },
      aliasesAdded: [DUP_EMAIL],
      before: { remove: { email: DUP_EMAIL } },
      after: { remove: { email: `merged+${DUP}@invalid.local`, mergedIntoId: KEEP } },
    });
    expect((diff.cancelledBookingIds as string[]).length).toBe(1);
    // The drawer's history for each account shows it.
    const detail = await json<{ audit: Array<{ action: string }>; aliases: string[] }>(
      await req(founder, `/api/users/${KEEP}/detail`),
    );
    expect(detail.data.audit.map((a) => a.action)).toContain('users.merge');
    expect(detail.data.aliases).toEqual([DUP_EMAIL]);
  });
});
