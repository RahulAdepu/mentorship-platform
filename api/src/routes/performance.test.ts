/**
 * Performance changes (docs/PERFORMANCE.md): optional keyset pagination, the settings cache, the
 * demos N+1 fix and the batched booking writes must return exactly what the endpoints returned
 * before.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import {
  createTestApp,
  createTestDb,
  seedTestData,
  insertSession,
  authedRequest,
  getNextSaturday,
  TEST_IDS,
} from '../test-helpers';
import { getDb } from '../db/drizzle';
import { SETTINGS_CACHE_TTL_MS, loadSettingsCached } from '../services/settings';
import { enqueueNotifications } from '../services/notifications';
import { instrumentD1, isDbStatsEnabled } from '../lib/db-stats';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const { FOUNDER_ID, INTERVIEWER_ID, CANDIDATE_ID } = TEST_IDS;
const INTERVIEWER2_ID = 'usr_intvw0002';
const CANDIDATES = ['usr_perfc0001', 'usr_perfc0002', 'usr_perfc0003', 'usr_perfc0004', 'usr_perfc0005'];
const T = (n: number) => `2026-01-01T00:00:${String(n).padStart(2, '0')}.000Z`;

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON from the API */
type Body = { ok: boolean; data: any; nextCursor?: string | null; error?: { code: string } };

describe('performance changes keep responses identical', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founder: string;
  let interviewer: string;
  let candidate: string;

  async function sql(text: string, ...args: unknown[]) {
    await db.db
      .prepare(text)
      .bind(...args)
      .run();
  }

  async function get(path: string, token: string): Promise<{ status: number; body: Body }> {
    const res = await app.request(authedRequest(path, token));
    return { status: res.status, body: (await res.json()) as Body };
  }

  /** Follows nextCursor with the given page size and returns every row. */
  async function allPages(path: string, token: string, limit: number) {
    const rows: unknown[] = [];
    let cursor: string | null | undefined = null;
    let pages = 0;
    do {
      const sep = path.includes('?') ? '&' : '?';
      const q = `${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const { status, body } = await get(path + q, token);
      expect(status).toBe(200);
      expect(body.data.length).toBeLessThanOrEqual(limit);
      rows.push(...body.data);
      cursor = body.nextCursor;
      pages++;
    } while (cursor && pages < 50);
    return { rows, pages };
  }

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    founder = await insertSession(db.db, FOUNDER_ID, SECRET);
    interviewer = await insertSession(db.db, INTERVIEWER_ID, SECRET);
    candidate = await insertSession(db.db, CANDIDATE_ID, SECRET);

    const sat = getNextSaturday();
    await sql(
      `INSERT INTO users (id, email, full_name, role, email_verified, status) VALUES (?, ?, 'Second Interviewer', 'INTERVIEWER', 1, 'ACTIVE')`,
      INTERVIEWER2_ID,
      'interviewer2@test.com',
    );
    for (const [i, id] of CANDIDATES.entries()) {
      await sql(
        `INSERT INTO users (id, email, full_name, role, email_verified, status) VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE')`,
        id,
        `${id}@test.com`,
        `Perf Candidate ${i + 1}`,
      );
    }
    await sql(
      `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, capacity, slot_type, label, status, booking_deadline_utc)
       VALUES ('slt_perf_a', ?, ?, ?, 60, 10, 'INTERVIEW', 'Slot P', 'OPEN', ?)`,
      sat,
      `${sat}T10:00:00.000Z`,
      `${sat}T11:00:00.000Z`,
      `${sat}T00:00:00.000Z`,
    );
    // Bookings with tied created_at values, so pages must break ties by id.
    const createdAt = [T(1), T(2), T(2), T(2), T(3)];
    for (const [i, cid] of CANDIDATES.entries()) {
      await sql(
        `INSERT INTO bookings (id, slot_id, candidate_id, interviewer_id, status, idempotency_key, created_at, updated_at)
         VALUES (?, 'slt_perf_a', ?, ?, 'CONFIRMED', ?, ?, ?)`,
        `bkg_perf${i}`,
        cid,
        i % 2 ? INTERVIEWER2_ID : INTERVIEWER_ID,
        `idem_perf${i}`,
        createdAt[i],
        createdAt[i],
      );
      await sql(
        `INSERT INTO evaluations (id, booking_id, interviewer_id, overall_score, outcome, created_at, updated_at)
         VALUES (?, ?, ?, 3, 'YES', ?, ?)`,
        `evl_perf${i}`,
        `bkg_perf${i}`,
        i % 2 ? INTERVIEWER2_ID : INTERVIEWER_ID,
        createdAt[i],
        createdAt[i],
      );
      await sql(
        `INSERT INTO slot_switch_requests (id, requester_booking_id, requester_id, target_slot_id, reason, created_at, updated_at)
         VALUES (?, ?, ?, 'slt_test000001', 'Seeded', ?, ?)`,
        `swr_perf${i}`,
        `bkg_perf${i}`,
        cid,
        createdAt[i],
        createdAt[i],
      );
      // Two dates, tied positions across dates.
      await sql(
        `INSERT INTO waitlists (id, candidate_id, target_date_ist, status, position, created_at) VALUES (?, ?, ?, 'WAITING', ?, ?)`,
        `wtl_perf${i}`,
        cid,
        i < 3 ? sat : '2099-01-03',
        (i % 3) + 1,
        createdAt[i],
      );
    }
    // Demos: a missing attendee ('Unknown'), duplicates across demos, and an id that only matches
    // the interviewer's id through LIKE wildcards ('_'), which must not count as attending.
    const demos: Array<[string, string, string[], string]> = [
      ['dmo_perf1', FOUNDER_ID, [INTERVIEWER_ID, 'usr_ghost'], '2026-02-01T10:00:00.000Z'],
      ['dmo_perf2', INTERVIEWER2_ID, [FOUNDER_ID], '2026-02-02T10:00:00.000Z'],
      ['dmo_perf3', INTERVIEWER_ID, [INTERVIEWER2_ID, FOUNDER_ID], '2026-02-02T10:00:00.000Z'],
      ['dmo_perf4', FOUNDER_ID, ['usrXintvw0001', INTERVIEWER2_ID], '2026-02-03T10:00:00.000Z'],
      ['dmo_perf5', INTERVIEWER2_ID, [INTERVIEWER2_ID, INTERVIEWER_ID, FOUNDER_ID], '2026-02-04T10:00:00.000Z'],
    ];
    for (const [id, presenter, attendees, start] of demos) {
      await sql(
        `INSERT INTO technical_demos (id, title, presenter_id, start_utc, end_utc, attendee_ids) VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        `Demo ${id}`,
        presenter,
        start,
        start,
        JSON.stringify(attendees),
      );
    }
  });
  afterAll(() => db.close());

  describe('pagination (optional limit / cursor)', () => {
    const lists: Array<[string, () => string]> = [
      ['/api/bookings', () => founder],
      ['/api/admin/waitlists', () => founder],
      ['/api/admin/switch-requests', () => founder],
      ['/api/evaluations', () => founder],
      ['/api/evaluations', () => interviewer],
      ['/api/ops/demos', () => founder],
      ['/api/ops/demos', () => interviewer],
    ];

    it.each(lists)('%s: pages of 2 add up to the unpaginated list, in order', async (path, token) => {
      const full = await get(path, token());
      expect(full.status).toBe(200);
      expect(full.body.nextCursor).toBeNull();
      expect(full.body.data.length).toBeGreaterThan(1);
      const { rows, pages } = await allPages(path, token(), 2);
      expect(rows).toEqual(full.body.data);
      expect(pages).toBe(Math.ceil(full.body.data.length / 2));
    });

    it('works together with the dateIst filter on admin bookings', async () => {
      const path = `/api/bookings?dateIst=${getNextSaturday()}`;
      const full = await get(path, founder);
      const { rows } = await allPages(path, founder, 1);
      expect(rows).toEqual(full.body.data);
    });

    it('orders admin bookings newest first, ties broken by id', async () => {
      const { body } = await get('/api/bookings', founder);
      const keys = body.data.map((b: any) => `${b.createdAt}|${b.id}`);
      expect(keys).toEqual([...keys].sort().reverse());
    });

    it.each(['0', '-1', '1001', 'abc', '2.5'])('rejects limit=%s with 400', async (limit) => {
      const { status, body } = await get(`/api/bookings?limit=${limit}`, founder);
      expect(status).toBe(400);
      expect(body.error?.code).toBe('VALIDATION_ERROR');
    });

    it.each(['garbage', 'WzFd', btoa(JSON.stringify([{}, 'x']))])('rejects cursor %s with 400', async (cursor) => {
      const { status } = await get(`/api/admin/switch-requests?cursor=${encodeURIComponent(cursor)}`, founder);
      expect(status).toBe(400);
    });

    it('accepts the maximum page size', async () => {
      const { status, body } = await get('/api/evaluations?limit=1000', founder);
      expect(status).toBe(200);
      expect(body.nextCursor).toBeNull();
    });
  });

  describe('GET /api/ops/demos (attendee names in one query)', () => {
    async function expected(viewerId: string | null) {
      const demos = await db.db
        .prepare(
          'SELECT d.*, u.full_name AS presenter_name FROM technical_demos d LEFT JOIN users u ON u.id = d.presenter_id ORDER BY d.start_utc DESC, d.id DESC',
        )
        .all<Record<string, string>>();
      const out = [];
      for (const d of demos.results) {
        const ids: string[] = JSON.parse(d.attendee_ids!);
        if (viewerId && d.presenter_id !== viewerId && !ids.includes(viewerId)) continue;
        const names = [];
        for (const id of ids) {
          const u = await db.db
            .prepare('SELECT full_name FROM users WHERE id = ?')
            .bind(id)
            .first<{ full_name: string }>();
          names.push(u ? u.full_name : 'Unknown');
        }
        out.push({ id: d.id, presenterName: d.presenter_name, attendeeIds: ids, attendeeNames: names });
      }
      return out;
    }
    const pick = (d: any) => ({
      id: d.id,
      presenterName: d.presenterName,
      attendeeIds: d.attendeeIds,
      attendeeNames: d.attendeeNames,
    });

    it('returns the same names, in order, as one lookup per attendee did', async () => {
      const { body } = await get('/api/ops/demos', founder);
      expect(body.data.map(pick)).toEqual(await expected(null));
      expect(body.data.find((d: any) => d.id === 'dmo_perf1').attendeeNames).toEqual(['Test Interviewer', 'Unknown']);
    });

    it('shows an interviewer only the demos they present or attend', async () => {
      const { body } = await get('/api/ops/demos', interviewer);
      expect(body.data.map(pick)).toEqual(await expected(INTERVIEWER_ID));
      expect(body.data.map((d: any) => d.id).sort()).toEqual(['dmo_perf1', 'dmo_perf3', 'dmo_perf5']);
    });

    it('validates all attendees of a new demo at once', async () => {
      const start = new Date(Date.now() + 86_400_000).toISOString();
      const end = new Date(Date.now() + 90_000_000).toISOString();
      const create = (attendeeIds: string[]) =>
        app.request(
          authedRequest('/api/ops/demos', founder, {
            method: 'POST',
            body: JSON.stringify({
              title: 'Batch check',
              presenterId: FOUNDER_ID,
              startUtc: start,
              endUtc: end,
              attendeeIds,
            }),
          }),
        );
      expect((await create([INTERVIEWER_ID, CANDIDATE_ID])).status).toBe(400);
      expect((await create([INTERVIEWER_ID, 'usr_ghost'])).status).toBe(400);
      const ok = await create([INTERVIEWER2_ID, INTERVIEWER_ID, INTERVIEWER2_ID]);
      expect(ok.status).toBe(201);
      const demo = ((await ok.json()) as Body).data;
      expect(demo.attendeeIds).toEqual([INTERVIEWER2_ID, INTERVIEWER_ID]);
      expect(demo.attendeeNames).toEqual(['Second Interviewer', 'Test Interviewer']);
    });
  });

  describe('GET /api/settings cache', () => {
    it('serves a cached copy within the TTL and refreshes on PATCH', async () => {
      const first = await get('/api/settings', candidate);
      expect(first.body.data.bufferMinutes).toBe(15);

      // A write that bypasses the API (another isolate, in production) is not seen until the TTL.
      await sql(
        `INSERT INTO system_settings (key, value, updated_by) VALUES ('bufferMinutes', '20', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        FOUNDER_ID,
      );
      expect((await get('/api/settings', candidate)).body.data.bufferMinutes).toBe(15);

      // A PATCH in this isolate refreshes the cache at once.
      const patched = await app.request(
        authedRequest('/api/settings', founder, { method: 'PATCH', body: JSON.stringify({ bufferMinutes: 30 }) }),
      );
      expect(patched.status).toBe(200);
      expect(((await patched.json()) as Body).data.bufferMinutes).toBe(30);
      expect((await get('/api/settings', candidate)).body.data.bufferMinutes).toBe(30);

      // After the TTL the next read goes back to D1.
      await sql(`UPDATE system_settings SET value = '40' WHERE key = 'bufferMinutes'`);
      const ddb = getDb(db.db);
      expect((await loadSettingsCached(ddb)).bufferMinutes).toBe(30);
      expect((await loadSettingsCached(ddb, Date.now() + SETTINGS_CACHE_TTL_MS + 1)).bufferMinutes).toBe(40);
    });

    it('keeps separate databases apart', async () => {
      const other = await createTestDb();
      try {
        expect((await loadSettingsCached(getDb(other.db))).bufferMinutes).toBe(15);
      } finally {
        other.close();
      }
    });
  });

  describe('batched booking writes', () => {
    it('create: response matches the stored booking; notifications and audit are written', async () => {
      const res = await app.request(
        authedRequest('/api/bookings', candidate, {
          method: 'POST',
          body: JSON.stringify({ slotId: 'slt_perf_a', idempotencyKey: 'perf-create-1', topicNote: 'Graphs' }),
        }),
      );
      expect(res.status).toBe(201);
      const created = ((await res.json()) as Body).data;
      const mine = (await get('/api/bookings/mine', candidate)).body.data;
      expect(mine.find((b: any) => b.id === created.id)).toEqual(created);
      expect(created).toMatchObject({ slotLabel: 'Slot P', status: 'CONFIRMED', topicNote: 'Graphs' });

      const notes = await db.db
        .prepare('SELECT channel, template, recipient_email FROM notifications WHERE payload LIKE ? ORDER BY template')
        .bind(`%${created.id}%`)
        .all();
      expect(notes.results).toEqual([
        { channel: 'EMAIL', template: 'booking.confirmed', recipient_email: 'candidate@test.com' },
        { channel: 'CALENDAR', template: 'calendar.upsert', recipient_email: 'candidate@test.com' },
      ]);
      const audit = await db.db
        .prepare("SELECT action FROM audit_logs WHERE entity_id = ? AND action = 'bookings.create'")
        .bind(created.id)
        .all();
      expect(audit.results).toHaveLength(1);

      // Replaying the same key returns the same booking.
      const replay = await app.request(
        authedRequest('/api/bookings', candidate, {
          method: 'POST',
          body: JSON.stringify({ slotId: 'slt_perf_a', idempotencyKey: 'perf-create-1' }),
        }),
      );
      expect(((await replay.json()) as Body).data).toEqual(created);
    });

    it('cancel (admin): notifies candidate and the assigned interviewer in the same batch', async () => {
      const res = await app.request(
        authedRequest('/api/bookings/bkg_perf1', founder, {
          method: 'DELETE',
          body: JSON.stringify({ reason: 'Perf check' }),
        }),
      );
      expect(res.status).toBe(200);
      const body = ((await res.json()) as Body).data;
      expect(body).toMatchObject({
        id: 'bkg_perf1',
        status: 'CANCELLED',
        cancelReason: 'Perf check',
        slotLabel: 'Slot P',
      });
      expect(body.interviewerId).toBe(INTERVIEWER2_ID);

      const notes = await db.db
        .prepare(
          "SELECT template, recipient_email, payload FROM notifications WHERE payload LIKE '%bkg_perf1%' ORDER BY template, recipient_email",
        )
        .all<{ template: string; recipient_email: string; payload: string }>();
      expect(notes.results.map((n) => [n.template, n.recipient_email])).toEqual([
        ['booking.cancelled', 'interviewer2@test.com'],
        ['booking.cancelled', 'usr_perfc0002@test.com'],
        ['calendar.delete', 'usr_perfc0002@test.com'],
      ]);
      // Pending switch requests of the booking were closed with it.
      const swr = await db.db.prepare("SELECT status FROM slot_switch_requests WHERE id = 'swr_perf1'").first();
      expect(swr).toEqual({ status: 'CANCELLED' });

      // A second cancel loses: nothing more is queued.
      const again = await app.request(
        authedRequest('/api/bookings/bkg_perf1', founder, {
          method: 'DELETE',
          body: JSON.stringify({ reason: 'Again' }),
        }),
      );
      expect(again.status).toBe(409);
    });
  });

  describe('enqueueNotifications (one batch)', () => {
    it('counts new rows and ignores duplicates within and across calls', async () => {
      const ddb = getDb(db.db);
      const item = { channel: 'EMAIL' as const, template: 'perf.test', entityId: 'x1', email: 'a@test.com' };
      expect(await enqueueNotifications(ddb, [item, { ...item, entityId: 'x2' }, item])).toBe(2);
      expect(await enqueueNotifications(ddb, [item])).toBe(0);
      expect(await enqueueNotifications(ddb, [])).toBe(0);
    });
  });

  describe('D1 stats instrumentation (local measurement only)', () => {
    it('is off unless DB_STATS=1 in development/test', () => {
      expect(isDbStatsEnabled({ APP_ENV: 'production', DB_STATS: '1' })).toBe(false);
      expect(isDbStatsEnabled({ APP_ENV: 'staging', DB_STATS: '1' })).toBe(false);
      expect(isDbStatsEnabled({ APP_ENV: 'development' })).toBe(false);
      expect(isDbStatsEnabled({ APP_ENV: 'development', DB_STATS: '1' })).toBe(true);
    });

    it('counts statements and round trips without changing results', async () => {
      const { db: wrapped, stats } = instrumentD1(db.db);
      const ddb = getDb(wrapped);
      const plain = await getDb(db.db).query.users.findMany();
      expect(await ddb.query.users.findMany()).toEqual(plain);
      await enqueueNotifications(ddb, [
        { channel: 'EMAIL', template: 'perf.stats', entityId: 'y1', email: 'b@test.com' },
        { channel: 'EMAIL', template: 'perf.stats', entityId: 'y2', email: 'b@test.com' },
      ]);
      expect(stats).toMatchObject({ queries: 3, roundTrips: 2 });
    });
  });
});
