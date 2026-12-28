import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const SLOT1 = 'slt_test000001';
const SLOT2 = 'slt_test000002';

type TestDb = Awaited<ReturnType<typeof createTestDb>>;
type TestApp = ReturnType<typeof createTestApp>;

/**
 * The sql.js fake answers synchronously, so concurrent requests never actually interleave
 * between their "read" and "write" steps. This wrapper yields to the event loop before every
 * statement (and before every batch), the way a remote D1 round-trip would, so concurrent
 * requests can both pass their pre-checks before either one writes. Batches still run as a
 * single transaction on the underlying fake.
 */
function interleaved(db: D1Database): D1Database {
  const yieldTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const raw = new WeakMap<object, D1PreparedStatement>();
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => {
    const w = {
      bind: (...values: unknown[]) => wrap(stmt.bind(...values)),
      first: async (col?: string) => {
        await yieldTurn();
        return col === undefined ? stmt.first() : stmt.first(col);
      },
      all: async () => {
        await yieldTurn();
        return stmt.all();
      },
      run: async () => {
        await yieldTurn();
        return stmt.run();
      },
      raw: async (opts?: { columnNames?: boolean }) => {
        await yieldTurn();
        return stmt.raw(opts as { columnNames: true });
      },
    } as unknown as D1PreparedStatement;
    raw.set(w, stmt);
    return w;
  };
  return {
    ...db,
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: async (stmts: D1PreparedStatement[]) => {
      await yieldTurn();
      return db.batch(stmts.map((s) => raw.get(s) ?? s));
    },
    exec: db.exec.bind(db),
    dump: db.dump.bind(db),
  } as D1Database;
}

async function addCandidates(db: TestDb, prefix: string, n: number): Promise<string[]> {
  const now = new Date().toISOString();
  const tokens: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = `usr_${prefix}${String(i).padStart(11 - prefix.length, '0')}`;
    await db.db
      .prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, username, created_at, updated_at)
       VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata', ?, ?, ?)`,
      )
      .bind(id, `${prefix}${i}@test.com`, `${prefix} ${i}`, id, now, now)
      .run();
    tokens.push(await insertSession(db.db, id, SECRET));
  }
  return tokens;
}

function client(app: TestApp) {
  const book = (token: string, slotId: string, key: string) =>
    app.request(
      authedRequest('/api/bookings', token, {
        method: 'POST',
        body: JSON.stringify({ slotId, idempotencyKey: key, topicNote: '' }),
      }),
    );
  const cancel = (token: string, id: string) =>
    app.request(
      authedRequest(`/api/bookings/${id}`, token, {
        method: 'DELETE',
        body: JSON.stringify({ reason: 'Changed my plans' }),
      }),
    );
  const reschedule = (token: string, id: string, newSlotId: string, key: string) =>
    app.request(
      authedRequest(`/api/bookings/${id}/reschedule`, token, {
        method: 'POST',
        body: JSON.stringify({ newSlotId, reason: 'Moving my slot', idempotencyKey: key }),
      }),
    );
  return { book, cancel, reschedule };
}

async function bookingId(res: Response): Promise<string> {
  expect(res.status).toBeLessThan(300);
  const { data } = (await res.json()) as { data: { id: string } };
  return data.id;
}

/** booked_count must always equal the number of seat-holding bookings in the slot. */
async function expectCountsConsistent(db: TestDb) {
  const rows = await db.db
    .prepare(
      `SELECT s.id, s.booked_count AS booked, s.capacity, s.status,
            (SELECT COUNT(*) FROM bookings b WHERE b.slot_id = s.id AND b.status = 'CONFIRMED') AS confirmed
     FROM interview_slots s`,
    )
    .all<{ id: string; booked: number; capacity: number; status: string; confirmed: number }>();
  for (const r of rows.results) {
    expect({ id: r.id, booked: r.booked }).toEqual({ id: r.id, booked: r.confirmed });
    expect(r.confirmed).toBeLessThanOrEqual(r.capacity);
  }
}

async function slotRow(db: TestDb, id: string) {
  return db.db
    .prepare('SELECT booked_count, status FROM interview_slots WHERE id = ?')
    .bind(id)
    .first<{ booked_count: number; status: string }>();
}

describe('Concurrent cancel / reschedule / switch keep slot counters exact', () => {
  let db: TestDb;
  let app: TestApp;
  let t: string[];
  let founder: string;
  let api: ReturnType<typeof client>;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(interleaved(db.db));
    await seedTestData(db.db);
    t = await addCandidates(db, 'race', 8);
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    api = client(app);
  });
  afterAll(() => db.close());

  it('two concurrent cancels of one booking decrement booked_count exactly once', async () => {
    const a = await bookingId(await api.book(t[0]!, SLOT1, 'dc-a'));
    const b = await bookingId(await api.book(t[1]!, SLOT1, 'dc-b'));
    expect((await slotRow(db, SLOT1))?.booked_count).toBe(2);
    expect((await slotRow(db, SLOT1))?.status).toBe('FULL');

    const results = await Promise.all([api.cancel(t[0]!, a), api.cancel(t[0]!, a)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);

    const slot = await slotRow(db, SLOT1);
    expect(slot?.booked_count).toBe(1);
    // A legacy two-seat slot shrinks to one seat on release (migration 0013).
    expect(slot?.status).toBe('FULL');

    // Once empty, the seat can be taken once, and only once: the slot must not overbook.
    expect((await api.cancel(t[1]!, b)).status).toBe(200);
    const refill = await Promise.all([api.book(t[2]!, SLOT1, 'dc-c'), api.book(t[3]!, SLOT1, 'dc-d')]);
    expect(refill.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await slotRow(db, SLOT1))?.status).toBe('FULL');
    await expectCountsConsistent(db);
  });

  it('cancel racing a reschedule: exactly one wins and counts match CONFIRMED rows', async () => {
    // Free a seat in SLOT1 (admin cancel) so the reschedule target is bookable.
    const mine = await db.db
      .prepare("SELECT id FROM bookings WHERE slot_id = ? AND status = 'CONFIRMED' ORDER BY created_at LIMIT 1")
      .bind(SLOT1)
      .first<{ id: string }>();
    expect(mine).toBeTruthy();
    expect(
      (
        await app.request(
          authedRequest(`/api/bookings/${mine!.id}`, founder, {
            method: 'DELETE',
            body: JSON.stringify({ reason: 'Admin freeing seat' }),
          }),
        )
      ).status,
    ).toBe(200);

    const f = await bookingId(await api.book(t[5]!, SLOT2, 'cr2-f'));
    const results = await Promise.all([api.cancel(t[5]!, f), api.reschedule(t[5]!, f, SLOT1, 'cr2-f-new')]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);

    const fConfirmed = await db.db
      .prepare(
        "SELECT COUNT(*) AS n FROM bookings WHERE candidate_id = (SELECT candidate_id FROM bookings WHERE id = ?) AND status = 'CONFIRMED'",
      )
      .bind(f)
      .first<{ n: number }>();
    // Either cancelled (0 active) or rescheduled (1 active) â€” never both.
    expect(fConfirmed!.n).toBe(results[1]!.status === 200 ? 1 : 0);
    await expectCountsConsistent(db);
  });

  it('switch approval racing a cancel keeps counts consistent', async () => {
    const g = await bookingId(await api.book(t[6]!, SLOT2, 'sw-g'));
    // Make sure SLOT1 has room for the switch target.
    await db.db.prepare("UPDATE interview_slots SET capacity = 5, status = 'OPEN' WHERE id = ?").bind(SLOT1).run();
    const sr = await app.request(
      authedRequest('/api/bookings/switch-requests', t[6]!, {
        method: 'POST',
        body: JSON.stringify({ requesterBookingId: g, targetSlotId: SLOT1, reason: 'Clash at work' }),
      }),
    );
    expect(sr.status).toBe(201);
    const { data: swr } = (await sr.json()) as { data: { id: string } };

    const results = await Promise.all([
      app.request(
        authedRequest(`/api/admin/switch-requests/${swr.id}/review`, founder, {
          method: 'POST',
          body: JSON.stringify({ decision: 'APPROVE', reviewNote: '' }),
        }),
      ),
      api.cancel(t[6]!, g),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    await expectCountsConsistent(db);
  });
});

describe('Database-maintained slot counters', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await createTestDb();
    await seedTestData(db.db);
  });
  afterAll(() => db.close());

  const insertBooking = (id: string, status: string) =>
    db.db
      .prepare(
        `INSERT INTO bookings (id, slot_id, candidate_id, status, idempotency_key)
     VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(id, SLOT1, TEST_IDS.CANDIDATE_ID, status, `k-${id}`)
      .run();

  it('counts follow booking status transitions and capacity is enforced', async () => {
    await insertBooking('bkg_trg_1', 'CONFIRMED');
    expect(await slotRow(db, SLOT1)).toEqual({ booked_count: 1, status: 'OPEN' });

    await db.db.prepare("UPDATE bookings SET status = 'CANCELLED' WHERE id = 'bkg_trg_1'").run();
    expect(await slotRow(db, SLOT1)).toEqual({ booked_count: 0, status: 'OPEN' });

    // A second close of an already-closed booking is rejected instead of decrementing again.
    await expect(
      db.db.prepare("UPDATE bookings SET status = 'CANCELLED' WHERE id = 'bkg_trg_1'").run(),
    ).rejects.toThrow(/BOOKING_NOT_CONFIRMED/);

    await db.db.prepare('UPDATE interview_slots SET capacity = 1 WHERE id = ?').bind(SLOT1).run();
    await db.db.prepare("UPDATE bookings SET status = 'CONFIRMED' WHERE id = 'bkg_trg_1'").run();
    expect(await slotRow(db, SLOT1)).toEqual({ booked_count: 1, status: 'FULL' });

    // Completing an interview keeps the seat taken (same as before counters moved to the DB).
    await db.db.prepare("UPDATE bookings SET status = 'COMPLETED' WHERE id = 'bkg_trg_1'").run();
    expect((await slotRow(db, SLOT1))?.booked_count).toBe(1);

    await db.db
      .prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone)
       VALUES ('usr_trgother01', 'trg@test.com', 'Other', 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata')`,
      )
      .run();
    await expect(
      db.db
        .prepare(
          `INSERT INTO bookings (id, slot_id, candidate_id, status, idempotency_key)
       VALUES ('bkg_trg_2', ?, 'usr_trgother01', 'CONFIRMED', 'k-trg-2')`,
        )
        .bind(SLOT1)
        .run(),
    ).rejects.toThrow(/SLOT_FULL/);
  });
});

describe('Idempotency keys are scoped to the candidate', () => {
  let db: TestDb;
  let app: TestApp;
  let t: string[];
  let api: ReturnType<typeof client>;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(interleaved(db.db));
    await seedTestData(db.db);
    t = await addCandidates(db, 'idem', 3);
    api = client(app);
  });
  afterAll(() => db.close());

  it("a key reused by another candidate does not return the first candidate's booking", async () => {
    const first = await bookingId(await api.book(t[0]!, SLOT1, 'shared-key'));
    const res = await api.book(t[1]!, SLOT1, 'shared-key');
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string }; data?: { id: string } };
    expect(body.error.code).toBe('CONFLICT');
    expect(JSON.stringify(body)).not.toContain(first);
  });

  it('the same candidate retrying a key concurrently gets the same booking', async () => {
    const results = await Promise.all([api.book(t[2]!, SLOT2, 'retry-key'), api.book(t[2]!, SLOT2, 'retry-key')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    const ids = await Promise.all(results.map(bookingId));
    expect(ids[0]).toBe(ids[1]);
    await expectCountsConsistent(db);
  });

  it('a reschedule key colliding with an existing key is a 409, not a 500', async () => {
    const mine = await db.db
      .prepare("SELECT id FROM bookings WHERE idempotency_key = 'retry-key'")
      .first<{ id: string }>();
    const res = await api.reschedule(t[2]!, mine!.id, SLOT1, 'shared-key');
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('CONFLICT');
    await expectCountsConsistent(db);
  });
});

describe('Saturday slot regeneration', () => {
  let db: TestDb;
  let app: TestApp;
  let founder: string;
  let candidate: string;

  const saturday = (weeksAhead: number) => {
    const d = new Date();
    // UTC throughout: mixing local getDay() with toISOString() picks a Sunday in the evening west of UTC.
    d.setUTCDate(d.getUTCDate() + weeksAhead * 7);
    while (d.getUTCDay() !== 6) d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  };
  const generate = (dateIst: string, replace = false) =>
    app.request(
      authedRequest('/api/slots/generate', founder, {
        method: 'POST',
        body: JSON.stringify({ dateIst, replaceOpenUnbooked: replace }),
      }),
    );

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(interleaved(db.db));
    await seedTestData(db.db);
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    candidate = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
  });
  afterAll(() => db.close());

  it('regenerating keeps slots referenced by waitlists and switch requests (no FK 500)', async () => {
    const date = saturday(3);
    const gen = await generate(date);
    expect(gen.status).toBe(200);
    const { data: slots } = (await gen.json()) as { data: Array<{ id: string; slotType: string }> };
    const interviews = slots.filter((s) => s.slotType === 'INTERVIEW');

    const wl = await app.request(
      authedRequest('/api/bookings/waitlist', candidate, {
        method: 'POST',
        body: JSON.stringify({ targetDateIst: date, preferredSlotId: interviews[0]!.id }),
      }),
    );
    expect(wl.status).toBe(201);

    const own = await bookingId(
      await app.request(
        authedRequest('/api/bookings', candidate, {
          method: 'POST',
          body: JSON.stringify({ slotId: SLOT1, idempotencyKey: 'regen-own', topicNote: '' }),
        }),
      ),
    );
    const sr = await app.request(
      authedRequest('/api/bookings/switch-requests', candidate, {
        method: 'POST',
        body: JSON.stringify({ requesterBookingId: own, targetSlotId: interviews[1]!.id, reason: 'Prefer later' }),
      }),
    );
    expect(sr.status).toBe(201);

    const regen = await generate(date, true);
    expect(regen.status).toBe(200);

    const kept = await db.db
      .prepare('SELECT id, status FROM interview_slots WHERE id IN (?, ?)')
      .bind(interviews[0]!.id, interviews[1]!.id)
      .all<{ id: string; status: string }>();
    expect(kept.results.map((r) => r.status)).toEqual(['CANCELLED', 'CANCELLED']);
  });

  it('concurrent generation for the same Saturday cannot create duplicate slots', async () => {
    const date = saturday(5);
    const results = await Promise.all([generate(date), generate(date)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);

    const dupes = await db.db
      .prepare(
        `SELECT start_utc, COUNT(*) AS n FROM interview_slots
       WHERE date_ist = ? AND status <> 'CANCELLED' GROUP BY start_utc HAVING n > 1`,
      )
      .bind(date)
      .all();
    expect(dupes.results).toHaveLength(0);
  });
});
