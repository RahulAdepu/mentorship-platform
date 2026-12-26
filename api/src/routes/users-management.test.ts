import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const COFOUNDER_ID = 'usr_mgmtcofound1';
const FOUNDER2_ID = 'usr_mgmtfound002';

type ApiBody<T = Record<string, unknown>> = { ok: boolean; data: T; error?: { code: string; message: string } };
type UserData = { id: string; email: string; fullName: string; role: string; status: string; emailVerified: boolean };

describe('User management edge cases (server-enforced)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founder: string;
  let cofounder: string;
  let candidate: string;

  const req = (token: string, path: string, method = 'GET', body?: unknown) =>
    app.request(authedRequest(path, token, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  const json = async <T = UserData>(res: Response) => (await res.json()) as ApiBody<T>;
  const invite = (token: string, body: Record<string, unknown>) =>
    req(token, '/api/users/invite', 'POST', { role: 'CANDIDATE', ...body });
  const row = (id: string) =>
    db.db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<Record<string, unknown>>();
  const lastAudit = (action: string) =>
    db.db
      .prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY timestamp_utc DESC, rowid DESC LIMIT 1')
      .bind(action)
      .first<{ summary: string; diff_sanitized: string; entity_id: string }>();
  const pendingInvites = (email: string) =>
    db.db
      .prepare(
        "SELECT COUNT(*) AS n FROM notifications WHERE template = 'user.invited' AND recipient_email = ? AND status = 'PENDING'",
      )
      .bind(email)
      .first<{ n: number }>()
      .then((r) => r!.n);
  /** Moves earlier invite emails out of the resend cool-down window. */
  const ageInvites = () =>
    db.db
      .prepare("UPDATE notifications SET created_at = '2000-01-01T00:00:00.000Z' WHERE template = 'user.invited'")
      .run();

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    await db.db
      .prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status) VALUES (?, 'co@test.com', 'Co Founder', 'CO_FOUNDER', 1, 'ACTIVE')`,
      )
      .bind(COFOUNDER_ID)
      .run();
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    cofounder = await insertSession(db.db, COFOUNDER_ID, SECRET);
    candidate = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
  });
  afterAll(() => db.close());

  describe('invite validation and duplicates', () => {
    it('canonicalises the email and name and audits the new account', async () => {
      const res = await invite(founder, { email: '  José.Ñúñez+Mentor@Example.COM ', fullName: '  José   Ñúñez ' });
      // Non-ASCII local part is not accepted (documented): the address must be ASCII before the @.
      expect(res.status).toBe(400);
      const ok = await invite(founder, { email: '  Jose.Nunez+Mentor@Example.COM ', fullName: '  José   Ñúñez ' });
      expect(ok.status).toBe(201);
      const user = (await json(ok)).data;
      expect(user).toMatchObject({ email: 'jose.nunez+mentor@example.com', fullName: 'José Ñúñez', status: 'INVITED' });
      const audit = await lastAudit('users.invite');
      expect(JSON.parse(audit!.diff_sanitized).after).toMatchObject({
        email: 'jose.nunez+mentor@example.com',
        role: 'CANDIDATE',
      });
    });

    it.each([
      ['zero-width injected name', { email: 'zw@test.com', fullName: 'Ad\u200Bmin' }, /invisible/],
      ['bidi override name', { email: 'bidi@test.com', fullName: 'Eve \u202Egnp.exe' }, /U\+202E/],
      ['markup name', { email: 'x1@test.com', fullName: '<script>alert(1)</script>' }, /"<"/],
      ['whitespace-only name', { email: 'x2@test.com', fullName: '   ' }, /required/],
      ['digits-only name', { email: 'x3@test.com', fullName: '1234' }, /letters/],
      ['emoji name', { email: 'x4@test.com', fullName: 'Party 🎉' }, /"🎉"/],
      ['email without TLD', { email: 'neha@localhost', fullName: 'Neha' }, /ending like/],
      ['email with consecutive dots', { email: 'ne..ha@test.com', fullName: 'Neha' }, /dot/],
      ['email with spaces', { email: 'ne ha@test.com', fullName: 'Neha' }, /spaces/],
      ['unknown role', { email: 'x5@test.com', fullName: 'Neha', role: 'ADMIN' }, /role/],
    ])('rejects %s with 400 and a clear message', async (_label, body, message) => {
      const res = await invite(founder, body);
      expect(res.status).toBe(400);
      expect((await json(res)).error!.message).toMatch(message);
    });

    it('accepts real-world names (mononyms, scripts, punctuation)', async () => {
      const names = ["O'Brien", '李小龙', 'Nguyễn Văn A', 'محمد', 'Björk', 'Dr. J. R. R. Tolkien', 'X Æ A-12'];
      for (const [i, fullName] of names.entries()) {
        const res = await invite(founder, { email: `name${i}@names.test`, fullName });
        expect(res.status, fullName).toBe(201);
        expect((await json(res)).data.fullName).toBe(fullName);
      }
    });

    it('inviting an existing address in any case is a 409 that says who it is', async () => {
      const res = await invite(founder, { email: 'FOUNDER@Test.com', fullName: 'Someone Else' });
      expect(res.status).toBe(409);
      expect((await json(res)).error).toMatchObject({
        code: 'CONFLICT',
        message: 'founder@test.com already has an account (active Founder).',
      });
    });

    it('re-inviting an INVITED address re-sends the invite instead of failing, with a cool-down', async () => {
      const first = await invite(founder, { email: 'resend@test.com', fullName: 'Re Send', role: 'INTERVIEWER' });
      expect(first.status).toBe(201);
      const created = (await json(first)).data;

      // Straight away: refused, so a double click cannot send two emails.
      const tooSoon = await invite(founder, { email: 'RESEND@test.com', fullName: 'Other Name' });
      expect(tooSoon.status).toBe(429);

      await ageInvites();
      const again = await invite(founder, { email: 'RESEND@test.com', fullName: 'Other Name', role: 'CANDIDATE' });
      expect(again.status).toBe(200);
      const body = (await json<UserData & { inviteResent: boolean }>(again)).data;
      expect(body).toMatchObject({ id: created.id, inviteResent: true, role: 'INTERVIEWER', fullName: 'Re Send' });
      expect(await pendingInvites('resend@test.com')).toBe(2);
      expect((await lastAudit('users.resendInvite'))!.entity_id).toBe(created.id);

      await ageInvites();
      const explicit = await req(founder, `/api/users/${created.id}/resend-invite`, 'POST');
      expect(explicit.status).toBe(200);
      expect(await pendingInvites('resend@test.com')).toBe(3);
    });

    it('resend-invite refuses accounts that are not pending invites', async () => {
      const res = await req(founder, `/api/users/${TEST_IDS.CANDIDATE_ID}/resend-invite`, 'POST');
      expect(res.status).toBe(409);
      expect((await json(res)).error!.message).toMatch(/only pending invites/);
    });

    it('a co-founder cannot invite a Founder, even in bulk', async () => {
      expect((await invite(cofounder, { email: 'f2@test.com', fullName: 'F Two', role: 'FOUNDER' })).status).toBe(403);
      const bulk = await req(cofounder, '/api/users/invite/bulk', 'POST', {
        role: 'FOUNDER',
        invites: [{ fullName: 'F Two', email: 'f2@test.com' }],
      });
      expect(bulk.status).toBe(403);
    });
  });

  describe('bulk invite', () => {
    it('invites valid lines, re-sends pending ones and reports every failure', async () => {
      await ageInvites();
      const res = await req(founder, '/api/users/invite/bulk', 'POST', {
        role: 'CANDIDATE',
        invites: [
          { fullName: 'Bulk One', email: 'Bulk1@Test.com' },
          { fullName: 'Bulk Two', email: 'bulk2@test.com' },
          { fullName: 'Bulk One Again', email: 'bulk1@test.com' },
          { fullName: 'Founder Dup', email: 'founder@TEST.com' },
          { fullName: 'Re Send', email: 'resend@test.com' },
          { fullName: '<b>', email: 'bad-name@test.com' },
          { fullName: 'Bad Mail', email: 'bad@@test.com' },
          'not an object',
        ],
      });
      expect(res.status).toBe(200);
      const data = (
        await json<{
          results: Array<{ email: string; outcome: string; message?: string }>;
          invited: number;
          resent: number;
          failed: number;
        }>(res)
      ).data;
      expect(data.results.map((r) => r.outcome)).toEqual([
        'INVITED',
        'INVITED',
        'INVALID',
        'EXISTS',
        'RESENT',
        'INVALID',
        'INVALID',
        'INVALID',
      ]);
      expect(data).toMatchObject({ invited: 2, resent: 1, failed: 5 });
      expect(data.results[0]!.email).toBe('bulk1@test.com');
      expect(data.results[3]!.message).toMatch(/already has an account/);
      expect(await pendingInvites('bulk2@test.com')).toBe(1);
    });

    it('caps a request at 200 people', async () => {
      const invites = Array.from({ length: 201 }, (_, i) => ({ fullName: 'Many People', email: `m${i}@test.com` }));
      const res = await req(founder, '/api/users/invite/bulk', 'POST', { role: 'CANDIDATE', invites });
      expect(res.status).toBe(400);
    });
  });

  describe('suspend and reactivate', () => {
    let targetId: string;
    let targetToken: string;

    beforeAll(async () => {
      targetId = 'usr_mgmtsusp0001';
      await db.db
        .prepare(
          `INSERT INTO users (id, email, full_name, role, email_verified, status, last_login_at) VALUES (?, 'susp@test.com', 'Sus Pended', 'CANDIDATE', 1, 'ACTIVE', '2026-01-01T00:00:00.000Z')`,
        )
        .bind(targetId)
        .run();
      targetToken = await insertSession(db.db, targetId, SECRET);
      await insertSession(db.db, targetId, SECRET); // a second device
      await db.db
        .prepare(
          `INSERT INTO bookings (id, slot_id, candidate_id, status, idempotency_key) VALUES ('bkg_mgmt_susp', 'slt_test000001', ?, 'CONFIRMED', 'idem_mgmt_susp')`,
        )
        .bind(targetId)
        .run();
    });

    it('suspending revokes every session at once and reports upcoming bookings (kept)', async () => {
      expect((await req(targetToken, '/api/me/profile')).status).toBe(200);
      const res = await req(founder, `/api/users/${targetId}/status`, 'PATCH', { status: 'SUSPENDED' });
      expect(res.status).toBe(200);
      const data = (await json<UserData & { upcomingBookings: number; sessionsRevoked: number }>(res)).data;
      expect(data).toMatchObject({ status: 'SUSPENDED', upcomingBookings: 1, sessionsRevoked: 2 });
      expect((await req(targetToken, '/api/me/profile')).status).toBe(401);
      const open = await db.db
        .prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND revoked_at IS NULL')
        .bind(targetId)
        .first<{ n: number }>();
      expect(open!.n).toBe(0);
      const booking = await db.db
        .prepare("SELECT status FROM bookings WHERE id = 'bkg_mgmt_susp'")
        .first<{ status: string }>();
      expect(booking!.status).toBe('CONFIRMED');
      const audit = JSON.parse((await lastAudit('users.updateStatus'))!.diff_sanitized);
      expect(audit).toMatchObject({ before: { status: 'ACTIVE' }, after: { status: 'SUSPENDED' }, sessionsRevoked: 2 });
    });

    it('a suspended user cannot sign in with an email code', async () => {
      const res = await app.request('http://localhost/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify({ email: 'SUSP@test.com' }),
      });
      expect(res.status).toBe(200); // same answer as for anyone, so accounts can't be probed
      const challenges = await db.db
        .prepare("SELECT COUNT(*) AS n FROM auth_challenges WHERE email = 'susp@test.com'")
        .first<{ n: number }>();
      expect(challenges!.n).toBe(0);
    });

    it('suspending again is a no-op that returns fresh data', async () => {
      const res = await req(founder, `/api/users/${targetId}/status`, 'PATCH', { status: 'SUSPENDED' });
      expect(res.status).toBe(200);
      expect((await json(res)).data.status).toBe('SUSPENDED');
    });

    it('reactivating restores ACTIVE for someone who has signed in before', async () => {
      const res = await req(founder, `/api/users/${targetId}/status`, 'PATCH', { status: 'ACTIVE' });
      expect((await json(res)).data.status).toBe('ACTIVE');
    });

    it('reactivating someone who never signed in puts them back to INVITED', async () => {
      const created = (await json(await invite(founder, { email: 'never@test.com', fullName: 'Never Signed' }))).data;
      await req(founder, `/api/users/${created.id}/status`, 'PATCH', { status: 'SUSPENDED' });
      const back = await req(founder, `/api/users/${created.id}/status`, 'PATCH', { status: 'ACTIVE' });
      expect((await json(back)).data.status).toBe('INVITED');
    });
  });

  describe('self, founder and co-founder rules', () => {
    it('nobody can suspend, demote, rename-by-email or remove themselves', async () => {
      expect((await req(cofounder, `/api/users/${COFOUNDER_ID}/status`, 'PATCH', { status: 'SUSPENDED' })).status).toBe(
        403,
      );
      expect((await req(cofounder, `/api/users/${COFOUNDER_ID}/role`, 'PATCH', { role: 'INTERVIEWER' })).status).toBe(
        403,
      );
      expect(
        (await req(cofounder, `/api/users/${COFOUNDER_ID}/details`, 'PATCH', { email: 'new-co@test.com' })).status,
      ).toBe(403);
      expect((await req(cofounder, `/api/users/${COFOUNDER_ID}`, 'DELETE')).status).toBe(403);
      expect(await row(COFOUNDER_ID)).toMatchObject({ role: 'CO_FOUNDER', status: 'ACTIVE', email: 'co@test.com' });
    });

    it('the last active Founder cannot be demoted, suspended or removed', async () => {
      for (const res of [
        await req(founder, `/api/users/${TEST_IDS.FOUNDER_ID}/role`, 'PATCH', { role: 'CO_FOUNDER' }),
        await req(founder, `/api/users/${TEST_IDS.FOUNDER_ID}/status`, 'PATCH', { status: 'SUSPENDED' }),
        await req(founder, `/api/users/${TEST_IDS.FOUNDER_ID}`, 'DELETE'),
      ]) {
        expect(res.status).toBe(409);
        expect((await json(res)).error!.message).toMatch(/only active Founder/);
      }
    });

    it('a co-founder cannot change a Founder in any way', async () => {
      await db.db
        .prepare(
          `INSERT INTO users (id, email, full_name, role, email_verified, status) VALUES (?, 'f2@test.com', 'Second Founder', 'FOUNDER', 1, 'ACTIVE')`,
        )
        .bind(FOUNDER2_ID)
        .run();
      for (const res of [
        await req(cofounder, `/api/users/${FOUNDER2_ID}/role`, 'PATCH', { role: 'INTERVIEWER' }),
        await req(cofounder, `/api/users/${FOUNDER2_ID}/status`, 'PATCH', { status: 'SUSPENDED' }),
        await req(cofounder, `/api/users/${FOUNDER2_ID}/details`, 'PATCH', { fullName: 'Hijacked' }),
      ]) {
        expect(res.status).toBe(403);
      }
      expect(
        (await req(cofounder, `/api/users/${TEST_IDS.CANDIDATE_ID}/role`, 'PATCH', { role: 'FOUNDER' })).status,
      ).toBe(403);
      expect(await row(FOUNDER2_ID)).toMatchObject({ role: 'FOUNDER', status: 'ACTIVE', full_name: 'Second Founder' });
    });

    it('with two Founders one may be demoted, and the guard holds for the other', async () => {
      const res = await req(founder, `/api/users/${FOUNDER2_ID}/role`, 'PATCH', { role: 'CO_FOUNDER' });
      expect(res.status).toBe(200);
      const audit = JSON.parse((await lastAudit('users.updateRole'))!.diff_sanitized);
      expect(audit).toMatchObject({ before: { role: 'FOUNDER' }, after: { role: 'CO_FOUNDER' } });
      expect(
        (await req(founder, `/api/users/${TEST_IDS.FOUNDER_ID}/role`, 'PATCH', { role: 'CO_FOUNDER' })).status,
      ).toBe(409);
    });

    it('a role change takes effect on the very next request (role is read per request)', async () => {
      const token = await insertSession(db.db, TEST_IDS.INTERVIEWER_ID, SECRET);
      expect((await req(token, '/api/users')).status).toBe(403);
      await req(founder, `/api/users/${TEST_IDS.INTERVIEWER_ID}/role`, 'PATCH', { role: 'CO_FOUNDER' });
      expect((await req(token, '/api/users')).status).toBe(200);
      await req(founder, `/api/users/${TEST_IDS.INTERVIEWER_ID}/role`, 'PATCH', { role: 'INTERVIEWER' });
      expect((await req(token, '/api/users')).status).toBe(403);
    });

    it('candidates cannot use any management endpoint', async () => {
      for (const [path, method] of [
        ['/api/users/search', 'GET'],
        ['/api/users/invite/bulk', 'POST'],
        [`/api/users/${TEST_IDS.FOUNDER_ID}/detail`, 'GET'],
        [`/api/users/${TEST_IDS.FOUNDER_ID}/details`, 'PATCH'],
        [`/api/users/${TEST_IDS.FOUNDER_ID}/resend-invite`, 'POST'],
        [`/api/users/${TEST_IDS.FOUNDER_ID}`, 'DELETE'],
      ] as const) {
        expect((await req(candidate, path, method, method === 'GET' ? undefined : {})).status, path).toBe(403);
      }
    });
  });

  describe('admin edits of name and email', () => {
    it('changes email with uniqueness (any case), signs the user out, unverifies and audits before/after', async () => {
      const token = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
      const taken = await req(founder, `/api/users/${TEST_IDS.CANDIDATE_ID}/details`, 'PATCH', {
        email: 'CO@test.com',
      });
      expect(taken.status).toBe(409);
      expect((await json(taken)).error!.message).toMatch(/co@test.com already has an account/);

      const res = await req(founder, `/api/users/${TEST_IDS.CANDIDATE_ID}/details`, 'PATCH', {
        email: ' Candidate.New@Test.com ',
        fullName: '  Test   Candidate ',
      });
      expect(res.status).toBe(200);
      expect((await json(res)).data).toMatchObject({ email: 'candidate.new@test.com', emailVerified: false });
      expect((await req(token, '/api/me/profile')).status).toBe(401);
      const audit = JSON.parse((await lastAudit('users.updateDetails'))!.diff_sanitized);
      expect(audit).toEqual({ before: { email: 'candidate@test.com' }, after: { email: 'candidate.new@test.com' } });

      // Put it back for the other tests.
      await req(founder, `/api/users/${TEST_IDS.CANDIDATE_ID}/details`, 'PATCH', { email: 'candidate@test.com' });
      candidate = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
    });

    it('renames with the shared name rules', async () => {
      const bad = await req(founder, `/api/users/${TEST_IDS.CANDIDATE_ID}/details`, 'PATCH', { fullName: 'A\u200Bb' });
      expect(bad.status).toBe(400);
      const good = await req(founder, `/api/users/${TEST_IDS.CANDIDATE_ID}/details`, 'PATCH', {
        fullName: 'Mary-Jane O’Brien',
      });
      expect((await json(good)).data.fullName).toBe('Mary-Jane O’Brien');
    });

    it('changing an invited user’s email moves the pending invite to the new address', async () => {
      await ageInvites();
      const created = (await json(await invite(founder, { email: 'typo@test.con', fullName: 'Typo User' }))).data;
      const res = await req(founder, `/api/users/${created.id}/details`, 'PATCH', { email: 'typo@test.com' });
      expect(res.status).toBe(200);
      expect(await pendingInvites('typo@test.con')).toBe(0);
      expect(await pendingInvites('typo@test.com')).toBe(1);
    });

    it('concurrent edits: last write wins and each response carries the fresh row', async () => {
      const [a, b] = await Promise.all([
        req(founder, `/api/users/${TEST_IDS.CANDIDATE_ID}/details`, 'PATCH', { fullName: 'Writer A' }),
        req(cofounder, `/api/users/${TEST_IDS.CANDIDATE_ID}/details`, 'PATCH', { fullName: 'Writer B' }),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      const stored = (await row(TEST_IDS.CANDIDATE_ID))!.full_name;
      expect(['Writer A', 'Writer B']).toContain(stored);
      for (const res of [a, b]) expect(['Writer A', 'Writer B']).toContain((await json(res)).data.fullName);
    });
  });

  describe('removing accounts', () => {
    it('a pending invite can be revoked: the account is removed and its queued email cancelled', async () => {
      await ageInvites();
      const created = (await json(await invite(founder, { email: 'revoke@test.com', fullName: 'Re Voke' }))).data;
      const res = await req(founder, `/api/users/${created.id}`, 'DELETE');
      expect(res.status).toBe(200);
      expect(await row(created.id)).toBeNull();
      expect(await pendingInvites('revoke@test.com')).toBe(0);
      expect((await lastAudit('users.revokeInvite'))!.entity_id).toBe(created.id);
    });

    it('active accounts and accounts with history are never hard-deleted', async () => {
      const res = await req(founder, `/api/users/${TEST_IDS.CANDIDATE_ID}`, 'DELETE');
      expect(res.status).toBe(409);
      expect((await json(res)).error!.message).toMatch(/Suspend/);

      // An INVITED account that somehow has a booking (e.g. booked for them by an admin).
      const created = (await json(await invite(founder, { email: 'hist@test.com', fullName: 'His Tory' }))).data;
      await db.db
        .prepare(
          `INSERT INTO bookings (id, slot_id, candidate_id, status, idempotency_key) VALUES ('bkg_mgmt_hist', 'slt_test000001', ?, 'CANCELLED', 'idem_mgmt_hist')`,
        )
        .bind(created.id)
        .run();
      const blocked = await req(founder, `/api/users/${created.id}`, 'DELETE');
      expect(blocked.status).toBe(409);
      expect(await row(created.id)).not.toBeNull();
    });
  });

  describe('search, counts and detail', () => {
    it('pages, sorts, filters and counts; search treats % and _ literally', async () => {
      const res = await req(founder, '/api/users/search?pageSize=2&page=1&sort=name');
      expect(res.status).toBe(200);
      const page = (
        await json<{
          items: UserData[];
          total: number;
          page: number;
          pageSize: number;
          counts: { total: number; byRole: Record<string, number>; byStatus: Record<string, number> };
        }>(res)
      ).data;
      expect(page.items).toHaveLength(2);
      expect(page.total).toBe(page.counts.total);
      expect(Object.values(page.counts.byRole).reduce((a, b) => a + b, 0)).toBe(page.counts.total);
      expect(Object.values(page.counts.byStatus).reduce((a, b) => a + b, 0)).toBe(page.counts.total);
      const sorted = [...page.items].map((u) => u.fullName.toLowerCase());
      expect(sorted).toEqual([...sorted].sort());

      const invited = (
        await json<{ items: UserData[]; total: number }>(
          await req(founder, '/api/users/search?status=INVITED&role=CANDIDATE&pageSize=100'),
        )
      ).data;
      expect(invited.items.every((u) => u.status === 'INVITED' && u.role === 'CANDIDATE')).toBe(true);

      const bySearch = (await json<{ items: UserData[] }>(await req(founder, '/api/users/search?search=BULK1'))).data;
      expect(bySearch.items.map((u) => u.email)).toEqual(['bulk1@test.com']);
      const literal = (await json<{ total: number }>(await req(founder, '/api/users/search?search=%25'))).data;
      expect(literal.total).toBe(0);

      expect((await req(founder, '/api/users/search?sort=password')).status).toBe(400);
      expect((await req(founder, '/api/users/search?role=ADMIN')).status).toBe(400);
    });

    it('detail returns profile, last login, booking counts and the account’s audit trail', async () => {
      const res = await req(founder, `/api/users/${TEST_IDS.CANDIDATE_ID}/detail`);
      expect(res.status).toBe(200);
      const d = (
        await json<{
          user: UserData & { lastLoginAt: string | null };
          profile: { userId: string };
          stats: { bookingsTotal: number; upcomingBookings: number; evaluations: number };
          audit: Array<{ action: string; diff: Record<string, unknown> }>;
        }>(res)
      ).data;
      expect(d.user.id).toBe(TEST_IDS.CANDIDATE_ID);
      expect(d.profile.userId).toBe(TEST_IDS.CANDIDATE_ID);
      expect(d.stats).toEqual({ bookingsTotal: 0, upcomingBookings: 0, evaluations: 0 });
      expect(d.audit.some((a) => a.action === 'users.updateDetails' && 'before' in a.diff)).toBe(true);
      expect((await req(founder, '/api/users/usr_missing/detail')).status).toBe(404);
    });
  });
});
