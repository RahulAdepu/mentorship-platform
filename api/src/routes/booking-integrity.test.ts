import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const SLOT = 'slt_test000001';

describe('Slot capacity enforcement', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  const tokens: string[] = [];

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    await db.db.prepare('UPDATE interview_slots SET capacity = 1 WHERE id = ?').bind(SLOT).run();
    const now = new Date().toISOString();
    for (let i = 0; i < 4; i++) {
      const id = `usr_race${String(i).padStart(7, '0')}`;
      await db.db
        .prepare(
          `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, username, created_at, updated_at)
         VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata', ?, ?, ?)`,
        )
        .bind(id, `race${i}@test.com`, `Race ${i}`, id, now, now)
        .run();
      tokens.push(await insertSession(db.db, id, SECRET));
    }
  });
  afterAll(() => db.close());

  it('database rejects a counter update past capacity', async () => {
    await expect(
      db.db.prepare('UPDATE interview_slots SET booked_count = capacity + 1 WHERE id = ?').bind(SLOT).run(),
    ).rejects.toThrow(/SLOT_FULL/);
  });

  it('concurrent bookings for the last seat: exactly one succeeds', async () => {
    const results = await Promise.all(
      tokens.map((t, i) =>
        app.request(
          authedRequest('/api/bookings', t, {
            method: 'POST',
            body: JSON.stringify({ slotId: SLOT, idempotencyKey: `race-${i}`, topicNote: '' }),
          }),
        ),
      ),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(tokens.length - 1);

    const slot = await db.db
      .prepare('SELECT booked_count, status FROM interview_slots WHERE id = ?')
      .bind(SLOT)
      .first<{ booked_count: number; status: string }>();
    expect(slot?.booked_count).toBe(1);
    expect(slot?.status).toBe('FULL');
    const confirmed = await db.db
      .prepare("SELECT COUNT(*) AS n FROM bookings WHERE slot_id = ? AND status = 'CONFIRMED'")
      .bind(SLOT)
      .first<{ n: number }>();
    expect(confirmed?.n).toBe(1);
  });
});

describe('Booking uniqueness and per-candidate limit', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let token: string;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    token = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
  });
  afterAll(() => db.close());

  const book = (slotId: string, key: string) =>
    app.request(
      authedRequest('/api/bookings', token, {
        method: 'POST',
        body: JSON.stringify({ slotId, idempotencyKey: key, topicNote: '' }),
      }),
    );
  const cancel = (id: string) =>
    app.request(
      authedRequest(`/api/bookings/${id}`, token, {
        method: 'DELETE',
        body: JSON.stringify({ reason: 'Changed my plans' }),
      }),
    );

  it('allows cancelling the same slot more than once', async () => {
    for (let round = 0; round < 2; round++) {
      const res = await book(SLOT, `cycle-${round}`);
      expect(res.status).toBe(201);
      const { data } = (await res.json()) as { data: { id: string } };
      expect((await cancel(data.id)).status).toBe(200);
    }
  });

  it('concurrent bookings by one candidate respect the active-booking limit', async () => {
    const results = await Promise.all([book(SLOT, 'dual-a'), book('slt_test000002', 'dual-b')]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    const active = await db.db
      .prepare("SELECT COUNT(*) AS n FROM bookings WHERE candidate_id = ? AND status = 'CONFIRMED'")
      .bind(TEST_IDS.CANDIDATE_ID)
      .first<{ n: number }>();
    expect(active?.n).toBe(1);
  });
});

describe('Legacy two-seat slot (from before migration 0013)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  const tokens: string[] = [];

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db); // Slot 1 has capacity 2
    const now = new Date().toISOString();
    for (let i = 0; i < 3; i++) {
      const id = `usr_legacy${String(i).padStart(5, '0')}`;
      await db.db
        .prepare(
          `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, username, created_at, updated_at)
         VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata', ?, ?, ?)`,
        )
        .bind(id, `legacy${i}@test.com`, `Legacy ${i}`, id, now, now)
        .run();
      tokens.push(await insertSession(db.db, id, SECRET));
    }
  });
  afterAll(() => db.close());

  const book = (i: number) =>
    app.request(
      authedRequest('/api/bookings', tokens[i]!, {
        method: 'POST',
        body: JSON.stringify({ slotId: SLOT, idempotencyKey: `legacy-${i}`, topicNote: '' }),
      }),
    );
  const slot = () =>
    db.db
      .prepare('SELECT capacity, booked_count, status FROM interview_slots WHERE id = ?')
      .bind(SLOT)
      .first<{ capacity: number; booked_count: number; status: string }>();

  it('shrinks to one seat when a booking is released, so nobody new can join', async () => {
    const first = (await (await book(0)).json()) as { data: { id: string } };
    expect((await book(1)).status).toBe(201);
    const cancelled = await app.request(
      authedRequest(`/api/bookings/${first.data.id}`, tokens[0]!, {
        method: 'DELETE',
        body: JSON.stringify({ reason: 'Changed my plans' }),
      }),
    );
    expect(cancelled.status).toBe(200);
    expect(await slot()).toEqual({ capacity: 1, booked_count: 1, status: 'FULL' });

    const third = await book(2);
    expect(third.status).toBe(409);
    expect(((await third.json()) as { error: { code: string } }).error.code).toBe('SLOT_FULL');
  });
});
