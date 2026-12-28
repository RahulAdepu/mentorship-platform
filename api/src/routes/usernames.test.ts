import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createTestApp,
  createTestDb,
  seedTestData,
  insertSession,
  authedRequest,
  getNextSaturday,
  TEST_IDS,
} from '../test-helpers';
import type { MergePreviewDTO } from '../../../shared/merge';
import { usernameTooSoonMessage } from '../../../shared/username';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const SLOT_1 = 'slt_test000001';
const SLOT_2 = 'slt_test000002';
const RAM = 'usr_ramkumar001';
const TONY = 'usr_tonystark01';
const DAY = 86_400_000;

type Me = { id: string; username: string | null; usernameChangeableAt: string | null; fullName: string };
type Envelope<T> = { ok: boolean; data: T; error?: { code: string; message: string } };

describe('Candidate usernames', () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let ram: string;
  let tony: string;
  let founder: string;

  const exec = (sqlText: string, ...binds: unknown[]) =>
    t.db
      .prepare(sqlText)
      .bind(...binds)
      .run();
  const req = (token: string, path: string, method = 'GET', body?: unknown) =>
    app.request(authedRequest(path, token, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  const json = async <T>(res: Response) => (await res.json()) as Envelope<T>;
  const setUsername = (token: string, username: unknown) => req(token, '/api/me/username', 'PUT', { username });
  const me = async (token: string) => (await json<Me>(await req(token, '/auth/session'))).data;
  const errorOf = async (res: Response) => {
    const body = await json<null>(res);
    return `${res.status} ${body.error?.code}: ${body.error?.message}`;
  };

  async function addCandidate(id: string, email: string, name: string, username: string | null = null) {
    const now = new Date().toISOString();
    await exec(
      `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, username, created_at, updated_at)
       VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata', ?, ?, ?)`,
      id,
      email,
      name,
      username,
      now,
      now,
    );
    return insertSession(t.db, id, SECRET);
  }

  let seq = 0;
  async function legacyBooking(candidateId: string, slotId: string) {
    const id = `bkg_legacy${++seq}`;
    await exec(
      `INSERT INTO bookings (id, slot_id, candidate_id, status, idempotency_key) VALUES (?, ?, ?, 'CONFIRMED', ?)`,
      id,
      slotId,
      candidateId,
      `idem_${id}`,
    );
    return id;
  }

  async function book(token: string, slotId: string) {
    const res = await req(token, '/api/bookings', 'POST', { slotId, idempotencyKey: `k-${slotId}-${token}` });
    expect(res.status).toBe(201);
    return (await json<{ id: string }>(res)).data.id;
  }

  async function slotHolder(token: string, slotId: string) {
    const res = await req(token, `/api/slots?dateIst=${getNextSaturday()}`);
    const text = await res.text();
    const slot = (
      JSON.parse(text) as Envelope<Array<{ id: string; holderName: string | null; heldByMe: boolean }>>
    ).data.find((s) => s.id === slotId)!;
    return { text, slot };
  }

  beforeEach(async () => {
    t = await createTestDb();
    app = createTestApp(t.db);
    await seedTestData(t.db);
    await exec('UPDATE interview_slots SET capacity = 1');
    ram = await addCandidate(RAM, 'ram@test.com', 'Ram Kumar');
    tony = await addCandidate(TONY, 'tony@test.com', 'Tony Stark');
    founder = await insertSession(t.db, TEST_IDS.FOUNDER_ID, SECRET);
  });
  afterEach(() => t.close());

  describe('PUT /api/me/username', () => {
    it('sets a username and returns the updated me; GET /auth/session includes it', async () => {
      expect(await me(ram)).toMatchObject({ username: null, usernameChangeableAt: null });
      const res = await setUsername(ram, '  Ram_K ');
      expect(res.status).toBe(200);
      expect((await json<Me>(res)).data).toMatchObject({ id: RAM, username: 'Ram_K', usernameChangeableAt: null });
      expect(await me(ram)).toMatchObject({ username: 'Ram_K', usernameChangeableAt: null });
    });

    it('refuses bad formats and reserved names with the shared messages', async () => {
      expect(await errorOf(await setUsername(ram, 'ab'))).toBe('400 VALIDATION_ERROR: Usernames are 3–15 characters.');
      expect(await errorOf(await setUsername(ram, '1tony'))).toBe(
        '400 VALIDATION_ERROR: Usernames must start with a letter.',
      );
      expect(await errorOf(await setUsername(ram, 'Admin'))).toBe(
        '400 VALIDATION_ERROR: That username is reserved. Choose another.',
      );
      expect(await errorOf(await setUsername(ram, 42))).toBe('400 VALIDATION_ERROR: Choose a username.');
    });

    it('case-insensitive duplicate → CONFLICT', async () => {
      expect((await setUsername(tony, 'Tony_Dev')).status).toBe(200);
      expect(await errorOf(await setUsername(ram, 'tony_dev'))).toBe('409 CONFLICT: That username is taken.');
      expect((await me(ram)).username).toBeNull();
    });

    it('two people racing for the same name: exactly one wins (the unique index is the guard)', async () => {
      const results = await Promise.all([setUsername(ram, 'Same_Name'), setUsername(tony, 'same_name')]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const loser = results.find((r) => r.status === 409)!;
      expect((await json<null>(loser)).error).toEqual({ code: 'CONFLICT', message: 'That username is taken.' });
    });

    it('the database itself refuses a case-insensitive duplicate', async () => {
      await exec(`UPDATE users SET username = 'Tony_Dev' WHERE id = ?`, TONY);
      await expect(exec(`UPDATE users SET username = 'TONY_DEV' WHERE id = ?`, RAM)).rejects.toThrow(/UNIQUE/);
    });

    it('a reserved name already held can be saved again or recased, not newly taken', async () => {
      await exec(`UPDATE users SET username = 'mentor' WHERE id = ?`, RAM);
      expect((await setUsername(ram, 'mentor')).status).toBe(200);
      expect((await setUsername(ram, 'Mentor')).status).toBe(200);
      expect((await me(ram)).username).toBe('Mentor');
      expect(await errorOf(await setUsername(ram, 'support'))).toBe(
        '400 VALIDATION_ERROR: That username is reserved. Choose another.',
      );
    });

    it('the first set is free; the first change starts the 30 days', async () => {
      expect((await setUsername(ram, 'ram_first')).status).toBe(200);
      const second = await setUsername(ram, 'ram_second');
      expect((await json<Me>(second)).data.username).toBe('ram_second');
      expect(second.status).toBe(200);

      const changedAt = (await me(ram)).usernameChangeableAt;
      expect(changedAt).not.toBeNull();
      expect(Date.parse(changedAt!) - Date.now()).toBeGreaterThan(29 * DAY);

      const third = await setUsername(ram, 'ram_third');
      expect(third.status).toBe(409);
      expect((await json<null>(third)).error?.message).toMatch(
        /^You can change your username again on [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/,
      );
      expect((await me(ram)).username).toBe('ram_second');
    });

    it('change within 30 days → CONFLICT with the IST date', async () => {
      // Sessions expire in real time, so the dates are relative to now rather than faked.
      const changedAt = new Date(Date.now() - 14 * DAY).toISOString();
      const changeableAt = new Date(Date.parse(changedAt) + 30 * DAY).toISOString();
      await exec(`UPDATE users SET username = 'ram_old', username_changed_at = ? WHERE id = ?`, changedAt, RAM);
      expect(await errorOf(await setUsername(ram, 'ram_new'))).toBe(
        `409 CONFLICT: ${usernameTooSoonMessage(changeableAt)}`,
      );
      expect((await me(ram)).usernameChangeableAt).toBe(changeableAt);
      expect((await me(ram)).username).toBe('ram_old');

      // 31 days on, the change goes through and starts a new 30 days.
      await exec(
        `UPDATE users SET username_changed_at = ? WHERE id = ?`,
        new Date(Date.now() - 31 * DAY).toISOString(),
        RAM,
      );
      expect((await me(ram)).usernameChangeableAt).toBeNull();
      expect((await setUsername(ram, 'ram_new')).status).toBe(200);
      const next = Date.parse((await me(ram)).usernameChangeableAt!);
      expect(Math.abs(next - (Date.now() + 30 * DAY))).toBeLessThan(60_000);
    });

    it('changing only the casing is allowed any time and does not start the clock', async () => {
      await setUsername(ram, 'ram_k');
      await setUsername(ram, 'ram_kumar');
      const before = (await me(ram)).usernameChangeableAt;
      const res = await setUsername(ram, 'Ram_Kumar');
      expect(res.status).toBe(200);
      expect((await me(ram)).username).toBe('Ram_Kumar');
      expect((await me(ram)).usernameChangeableAt).toBe(before);

      await setUsername(tony, 'tony_dev');
      const tonyCase = await setUsername(tony, 'Tony_Dev');
      expect(tonyCase.status).toBe(200);
      expect((await me(tony)).usernameChangeableAt).toBeNull();
    });
  });

  describe('names other candidates see', () => {
    it('slot holderName === @tony_dev, with no real name, email or id', async () => {
      await setUsername(tony, 'tony_dev');
      await setUsername(ram, 'ram_k');
      await book(tony, SLOT_1);
      const seen = await slotHolder(ram, SLOT_1);
      expect(seen.slot).toMatchObject({ holderName: '@tony_dev', heldByMe: false });
      for (const secret of ['Tony Stark', 'Stark', 'tony@test.com', TONY]) expect(seen.text).not.toContain(secret);
      expect((await slotHolder(tony, SLOT_1)).slot).toMatchObject({ holderName: '@tony_dev', heldByMe: true });
    });

    it('holder without username shows Booked', async () => {
      await legacyBooking(TONY, SLOT_1);
      const seen = await slotHolder(ram, SLOT_1);
      expect(seen.slot).toMatchObject({ holderName: 'Booked', heldByMe: false });
      expect(seen.text).not.toContain('Tony');
    });

    it('swap DTO names are handles; the admin list keeps real names and adds usernames', async () => {
      await setUsername(ram, 'ram_k');
      await setUsername(tony, 'tony_dev');
      const ramBooking = await book(ram, SLOT_1);
      await book(tony, SLOT_2);
      const created = await req(ram, '/api/bookings/switch-requests', 'POST', {
        requesterBookingId: ramBooking,
        targetSlotId: SLOT_2,
        reason: 'Please swap with me',
        kind: 'SWAP',
      });
      expect(created.status).toBe(201);
      const swap = (await json<{ id: string; counterpartyName: string; requesterShortName: string }>(created)).data;
      expect(swap).toMatchObject({ counterpartyName: '@tony_dev', requesterShortName: '@ram_k' });

      const incoming = await req(tony, '/api/bookings/switch-requests/incoming');
      const text = await incoming.text();
      expect((JSON.parse(text) as Envelope<Array<{ requesterShortName: string }>>).data[0]).toMatchObject({
        requesterShortName: '@ram_k',
      });
      for (const secret of ['Ram Kumar', 'ram@test.com', RAM]) expect(text).not.toContain(secret);

      const admin = await req(founder, '/api/admin/switch-requests');
      const listed = (await json<Array<Record<string, unknown>>>(admin)).data.find((r) => r.id === swap.id)!;
      expect(listed).toMatchObject({
        requesterName: 'Ram Kumar',
        requesterUsername: 'ram_k',
        counterpartyName: 'Tony Stark',
        counterpartyUsername: 'tony_dev',
        requesterShortName: '@ram_k',
      });
    });

    it('the admin users list includes each username', async () => {
      await setUsername(tony, 'tony_dev');
      const res = await req(founder, '/api/users/search?pageSize=100');
      const items = (await json<{ items: Array<{ id: string; username: string | null }> }>(res)).data.items;
      expect(items.find((u) => u.id === TONY)?.username).toBe('tony_dev');
      expect(items.find((u) => u.id === RAM)?.username).toBeNull();
    });

    it('the admin users search matches usernames, with or without the @', async () => {
      await setUsername(tony, 'Iron_Coder');
      for (const path of ['/api/users/search?search=', '/api/users/search?q=']) {
        for (const q of ['iron_co', '@Iron_Coder']) {
          const res = await req(founder, `${path}${encodeURIComponent(q)}`);
          const items = (await json<{ items: Array<{ id: string }> }>(res)).data.items;
          expect(items.map((u) => u.id)).toEqual([TONY]);
        }
      }
      const flat = await req(founder, `/api/users?search=${encodeURIComponent('@iron')}`);
      expect((await json<Array<{ id: string }>>(flat)).data.map((u) => u.id)).toEqual([TONY]);
    });
  });

  describe('USERNAME_REQUIRED gate', () => {
    const REQUIRED = '409 USERNAME_REQUIRED: Choose a username before booking.';

    it('booking without username → 409 USERNAME_REQUIRED', async () => {
      const res = await req(ram, '/api/bookings', 'POST', { slotId: SLOT_1, idempotencyKey: 'no-name' });
      expect(await errorOf(res)).toBe(REQUIRED);
      await setUsername(ram, 'ram_k');
      await book(ram, SLOT_1);
    });

    it('reschedule, waitlist join and switch request are refused too', async () => {
      const bookingId = await legacyBooking(RAM, SLOT_1);
      await legacyBooking(TONY, SLOT_2);
      expect(
        await errorOf(
          await req(ram, `/api/bookings/${bookingId}/reschedule`, 'POST', {
            newSlotId: SLOT_2,
            reason: 'Clash at work',
            idempotencyKey: 'resched-1',
          }),
        ),
      ).toBe(REQUIRED);
      expect(
        await errorOf(await req(ram, '/api/bookings/waitlist', 'POST', { targetDateIst: getNextSaturday() })),
      ).toBe(REQUIRED);
      for (const kind of ['SWAP', 'ADMIN']) {
        expect(
          await errorOf(
            await req(ram, '/api/bookings/switch-requests', 'POST', {
              requesterBookingId: bookingId,
              targetSlotId: SLOT_2,
              reason: 'Please swap with me',
              kind,
            }),
          ),
        ).toBe(REQUIRED);
      }
      // Cancelling stays possible without a username.
      const cancel = await req(ram, `/api/bookings/${bookingId}`, 'DELETE', { reason: 'Cannot make it' });
      expect(cancel.status).toBe(200);
    });

    it('staff acting on a candidate without a username are not stopped', async () => {
      await exec(`UPDATE interview_slots SET capacity = 2`);
      const bookingId = await legacyBooking(RAM, SLOT_1);
      const res = await req(founder, `/api/bookings/${bookingId}/reschedule`, 'POST', {
        newSlotId: SLOT_2,
        reason: 'Admin move',
        idempotencyKey: 'admin-resched',
      });
      expect(res.status).toBe(200);
    });
  });

  describe('account merge', () => {
    async function merge(keep: string, remove: string) {
      const p = (
        await json<MergePreviewDTO>(await req(founder, `/api/users/merge/preview?keep=${keep}&remove=${remove}`))
      ).data;
      const res = await req(founder, '/api/users/merge', 'POST', {
        keepId: keep,
        removeId: remove,
        confirmEmail: p.remove.user.email,
        keepVersion: p.keep.version,
        removeVersion: p.remove.version,
      });
      expect(res.status).toBe(200);
    }
    const usernameOf = async (id: string) =>
      (await t.db.prepare('SELECT username, username_changed_at FROM users WHERE id = ?').bind(id).first<{
        username: string | null;
        username_changed_at: string | null;
      }>())!;

    it("merge keeps primary's username", async () => {
      await setUsername(ram, 'ram_keep');
      await setUsername(tony, 'tony_gone');
      await merge(RAM, TONY);
      expect((await usernameOf(RAM)).username).toBe('ram_keep');
      expect((await usernameOf(TONY)).username).toBeNull();
      // The duplicate's name is free again.
      const priya = await addCandidate('usr_priya00001', 'priya@test.com', 'Priya Sharma');
      expect((await setUsername(priya, 'tony_gone')).status).toBe(200);
    });

    it("merge adopts secondary's username when the primary has none", async () => {
      await exec(
        `UPDATE users SET username = 'Tony_Dev', username_changed_at = '2026-12-01T00:00:00.000Z' WHERE id = ?`,
        TONY,
      );
      await merge(RAM, TONY);
      expect(await usernameOf(RAM)).toEqual({ username: 'Tony_Dev', username_changed_at: '2026-12-01T00:00:00.000Z' });
      expect((await usernameOf(TONY)).username).toBeNull();
    });
  });

  describe('POST /api/users/:id/clear-username (founder only)', () => {
    const clear = (token: string, id: string) => req(token, `/api/users/${id}/clear-username`, 'POST');

    it('clears the username, frees the name, shows "Booked" and records a CRITICAL audit entry', async () => {
      await setUsername(tony, 'rude_name');
      await book(tony, SLOT_1);
      const res = await clear(founder, TONY);
      expect(res.status).toBe(200);
      expect((await json<Me>(res)).data).toMatchObject({ id: TONY, username: null });
      expect(await me(tony)).toMatchObject({ username: null });
      const { text, slot } = await slotHolder(ram, SLOT_1);
      expect(slot.holderName).toBe('Booked');
      expect(text).not.toContain('rude_name');
      const audit = await t.db
        .prepare(
          `SELECT action, severity, summary, diff_sanitized FROM audit_logs WHERE action = 'users.clearUsername'`,
        )
        .first<{ action: string; severity: string; summary: string; diff_sanitized: string }>();
      expect(audit).toMatchObject({
        severity: 'CRITICAL',
        summary: 'Cleared the username @rude_name of tony@test.com',
      });
      expect(JSON.parse(audit!.diff_sanitized)).toEqual({
        before: { username: 'rude_name' },
        after: { username: null },
      });
      // Anyone may take the name again; the person must choose before booking again.
      expect((await setUsername(ram, 'rude_name')).status).toBe(200);
    });

    it('keeps the 30-day clock: the person picks a new name now but cannot change it again early', async () => {
      const recent = new Date(Date.now() - 2 * DAY).toISOString();
      await exec(`UPDATE users SET username = 'tony_one', username_changed_at = ? WHERE id = ?`, recent, TONY);
      expect((await clear(founder, TONY)).status).toBe(200);
      expect((await setUsername(tony, 'tony_two')).status).toBe(200);
      const again = await setUsername(tony, 'tony_three');
      expect(again.status).toBe(409);
      expect((await json<null>(again)).error?.message).toBe(
        usernameTooSoonMessage(new Date(Date.parse(recent) + 30 * DAY).toISOString()),
      );
    });

    it('refuses co-founders, candidates, accounts without a username and merged accounts', async () => {
      const now = new Date().toISOString();
      await exec(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
         VALUES ('usr_cofounder01', 'co@test.com', 'Co Founder', 'CO_FOUNDER', 1, 'ACTIVE', 'Asia/Kolkata', ?, ?)`,
        now,
        now,
      );
      const co = await insertSession(t.db, 'usr_cofounder01', SECRET);
      await setUsername(tony, 'tony_dev');
      expect(await errorOf(await clear(co, TONY))).toMatch(/^403 FORBIDDEN/);
      expect(await errorOf(await clear(ram, TONY))).toMatch(/^403 FORBIDDEN/);
      expect(await errorOf(await clear(founder, RAM))).toBe('409 CONFLICT: This account has no username to clear.');
      expect(await errorOf(await clear(founder, 'usr_nobody0001'))).toMatch(/^404 NOT_FOUND/);
      await exec(`UPDATE users SET merged_into_id = ? WHERE id = ?`, RAM, TONY);
      expect(await errorOf(await clear(founder, TONY))).toBe(
        '409 CONFLICT: This account was merged into another account and can no longer be changed.',
      );
      expect(await me(ram)).toMatchObject({ username: null });
    });
  });

  describe('GET /api/me/username/suggestions', () => {
    const suggestions = async (token: string) => {
      const res = await req(token, '/api/me/username/suggestions');
      expect(res.status).toBe(200);
      return (await json<{ suggestions: string[] }>(res)).data.suggestions;
    };

    it('gives six valid, short ideas, three with the first name', async () => {
      const ideas = await suggestions(ram);
      expect(ideas).toHaveLength(6);
      expect(new Set(ideas).size).toBe(6);
      expect(ideas.slice(0, 3).every((n) => n.includes('ram'))).toBe(true);
      for (const n of ideas) expect(n).toMatch(/^[a-z][a-z0-9_]{2,14}$/);
    });

    it('never suggests a name that is taken, in any casing', async () => {
      const first = await suggestions(ram);
      let i = 0;
      for (const name of first) {
        await addCandidate(`usr_taken0000${i++}`, `taken${i}@test.com`, 'Taken Person', name.toUpperCase());
      }
      for (let round = 0; round < 5; round++) {
        const again = await suggestions(ram);
        expect(again).toHaveLength(6);
        expect(again.filter((n) => first.includes(n))).toEqual([]);
      }
    });

    it('a picked suggestion saves', async () => {
      const [idea] = await suggestions(tony);
      expect((await setUsername(tony, idea)).status).toBe(200);
      expect(await me(tony)).toMatchObject({ username: idea });
    });

    it('needs a signed-in user', async () => {
      expect((await app.request('/api/me/username/suggestions')).status).toBe(401);
    });
  });

  describe('length limit and brand names', () => {
    it('refuses new names over 15 characters but keeps a longer name someone already holds', async () => {
      expect(await errorOf(await setUsername(ram, 'a'.repeat(16)))).toBe(
        '400 VALIDATION_ERROR: Usernames are 3–15 characters.',
      );
      await exec(`UPDATE users SET username = 'ram_kumar_devops1' WHERE id = ?`, RAM);
      expect((await setUsername(ram, 'Ram_Kumar_DevOps1')).status).toBe(200);
      expect(await me(ram)).toMatchObject({ username: 'Ram_Kumar_DevOps1' });
    });

    it('refuses a bare brand name but allows one inside a name', async () => {
      expect(await errorOf(await setUsername(ram, 'GitHub'))).toBe(
        "400 VALIDATION_ERROR: A brand name on its own can't be a username. Add your own touch, like k8s_ram.",
      );
      expect((await setUsername(ram, 'github_ram')).status).toBe(200);
    });
  });
});
