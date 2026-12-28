/**
 * PATCH /api/slots/:id with startMinuteIst / durationMin: editing the time of an unbooked slot.
 * Seeded slots (test-helpers): next Saturday, Slot 1 = 10:00-11:00 IST, Slot 2 = 11:30-12:30 IST.
 * Each test makes its own slots so they stay independent. See docs/SLOT_EDITING.md.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const SAT_OFFSET_DAYS = 35; // a Saturday far enough out that nothing else uses it

function saturday(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + SAT_OFFSET_DAYS);
  while (d.getUTCDay() !== 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

describe('PATCH /api/slots/:id time edit', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founder: string;
  let candidate: string;
  let interviewer: string;
  const dateIst = saturday();
  let n = 0;

  /** IST minute-of-day to UTC ISO on the test Saturday. */
  const utc = (min: number) =>
    new Date(
      Date.UTC(+dateIst.slice(0, 4), +dateIst.slice(5, 7) - 1, +dateIst.slice(8, 10), 0, min - 330),
    ).toISOString();

  /** Inserts a slot or break straight into the DB (IST minutes) and returns its id. */
  async function makeSlot(startMin: number, endMin: number, opts: { type?: string; label?: string } = {}) {
    const id = `slt_edit_${++n}`;
    const type = opts.type ?? 'INTERVIEW';
    await db.db
      .prepare(
        `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 15, ?, 0, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        dateIst,
        utc(startMin),
        utc(endMin),
        type === 'BREAK' ? 60 : endMin - startMin, // duration_min is CHECKed to 45/60; a break keeps the template's 60
        type === 'BREAK' ? 0 : 1,
        type,
        opts.label ?? `Slot ${n}`,
        type === 'BREAK' ? 'BLOCKED' : 'OPEN',
        utc(startMin - 1440),
        new Date().toISOString(),
        new Date().toISOString(),
      )
      .run();
    return id;
  }

  const patch = (token: string, id: string, body: unknown) =>
    app.request(authedRequest(`/api/slots/${id}`, token, { method: 'PATCH', body: JSON.stringify(body) }));
  type Body = { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } };

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    candidate = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
    interviewer = await insertSession(db.db, TEST_IDS.INTERVIEWER_ID, SECRET);
  });
  afterAll(() => db.close());

  it('moves an empty slot: new end, duration, deadline and an audit row', async () => {
    const id = await makeSlot(9 * 60, 10 * 60, { label: 'Slot A' });
    const res = await patch(founder, id, { startMinuteIst: 13 * 60 + 30, durationMin: 45 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Body;
    expect(body.data).toMatchObject({
      startUtc: utc(13 * 60 + 30),
      endUtc: utc(14 * 60 + 15),
      durationMin: 45,
      label: 'Slot A',
      bookingDeadlineUtc: utc(13 * 60 + 30 - 24 * 60), // settings.bookingDeadlineHours = 24
    });
    const audit = await db.db
      .prepare(`SELECT summary, diff_sanitized FROM audit_logs WHERE action = 'slots.update' AND entity_id = ?`)
      .bind(id)
      .first<{ summary: string; diff_sanitized: string }>();
    expect(audit!.summary).toBe('Moved Slot A to 1:30–2:15 PM IST');
    const diff = JSON.parse(audit!.diff_sanitized);
    expect(diff.from.startUtc).toBe(utc(9 * 60));
    expect(diff.to.startUtc).toBe(utc(13 * 60 + 30));
  });

  it('keeps the current length when only the start is sent', async () => {
    const id = await makeSlot(15 * 60, 15 * 60 + 45);
    const body = (await (await patch(founder, id, { startMinuteIst: 20 * 60 })).json()) as Body;
    expect(body.data).toMatchObject({ endUtc: utc(20 * 60 + 45), durationMin: 45 });
  });

  it('can move a panel break (deadline is its start)', async () => {
    const id = await makeSlot(22 * 60, 22 * 60 + 15, { type: 'BREAK', label: 'Tea' });
    const body = (await (await patch(founder, id, { startMinuteIst: 22 * 60 + 30, durationMin: 30 })).json()) as Body;
    // Free length for a break; its duration_min column (the template's slot length) is untouched.
    expect(body.data).toMatchObject({
      startUtc: utc(22 * 60 + 30),
      endUtc: utc(23 * 60),
      durationMin: 60,
      bookingDeadlineUtc: utc(22 * 60 + 30),
    });
  });

  it('refuses a slot that has a booking, and leaves it untouched', async () => {
    const id = await makeSlot(6 * 60, 7 * 60);
    await db.db
      .prepare(
        `INSERT INTO bookings (id, slot_id, candidate_id, status, idempotency_key) VALUES ('bkg_edit_1', ?, ?, 'CONFIRMED', 'k-edit-1')`,
      )
      .bind(id, TEST_IDS.CANDIDATE_ID)
      .run();
    const res = await patch(founder, id, { startMinuteIst: 6 * 60 + 30 });
    expect(res.status).toBe(409);
    const body = (await res.json()) as Body;
    expect(body.error!.message).toMatch(/Someone has booked this slot/);
    const row = await db.db
      .prepare('SELECT start_utc FROM interview_slots WHERE id = ?')
      .bind(id)
      .first<{ start_utc: string }>();
    expect(row!.start_utc).toBe(utc(6 * 60));
  });

  it('race: a booking that lands after the read but before the write still gives CONFLICT', async () => {
    const id = await makeSlot(4 * 60, 5 * 60);
    // The route reads booked_count = 0, then we simulate a booking arriving by bumping the counter
    // exactly when the route loads settings (between its read and its guarded UPDATE).
    const realPrepare = db.db.prepare.bind(db.db);
    let fired = false;
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      if (!fired && /system_settings/i.test(sql)) {
        fired = true;
        void db.db.exec(`UPDATE interview_slots SET booked_count = 1 WHERE id = '${id}'`);
      }
      return realPrepare(sql);
    });
    const res = await patch(founder, id, { startMinuteIst: 4 * 60 + 30 });
    spy.mockRestore();
    expect(fired).toBe(true);
    expect(res.status).toBe(409);
    const row = await db.db
      .prepare('SELECT start_utc FROM interview_slots WHERE id = ?')
      .bind(id)
      .first<{ start_utc: string }>();
    expect(row!.start_utc).toBe(utc(4 * 60));
  });

  it('refuses an overlap and names the clashing slot in IST; touching ends are fine', async () => {
    const a = await makeSlot(2 * 60, 3 * 60, { label: 'Early' });
    const b = await makeSlot(8 * 60 + 30, 9 * 60 + 30, { label: 'Mover' });
    const clash = await patch(founder, b, { startMinuteIst: 2 * 60 + 30 });
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as Body).error!.message).toBe('That time overlaps Early (2–3 AM IST).');
    const touch = await patch(founder, b, { startMinuteIst: 3 * 60 });
    expect(touch.status).toBe(200);
    expect(a).toBeTruthy();
  });

  it.each([
    ['not on 5 minutes', { startMinuteIst: 601 }],
    ['duration too short', { durationMin: 10 }],
    ['duration too long', { durationMin: 185 }],
    ['duration not on 5 minutes', { durationMin: 47 }],
    ['interview length other than 45/60', { durationMin: 90 }],
    ['non-numeric start', { startMinuteIst: 'ten' }],
    ['start outside the day', { startMinuteIst: 1440 }],
    ['runs past midnight', { startMinuteIst: 23 * 60 + 30, durationMin: 60 }],
  ])('refuses %s with 400', async (_name, payload) => {
    const id = await makeSlot(12 * 60, 13 * 60);
    const res = await patch(founder, id, payload);
    expect(res.status).toBe(400);
    await db.db.prepare('DELETE FROM interview_slots WHERE id = ?').bind(id).run(); // next case reuses 12:00
  });

  it('refuses a slot in the past', async () => {
    const id = 'slt_edit_past';
    const start = new Date(Date.now() - 2 * 86_400_000);
    await db.db
      .prepare(
        `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at)
         VALUES (?, ?, ?, ?, 60, 15, 1, 0, 'INTERVIEW', 'Old', 'OPEN', ?, ?, ?)`,
      )
      .bind(
        id,
        start.toISOString().slice(0, 10),
        start.toISOString(),
        new Date(+start + 3_600_000).toISOString(),
        start.toISOString(),
        start.toISOString(),
        start.toISOString(),
      )
      .run();
    const res = await patch(founder, id, { startMinuteIst: 600 });
    expect(res.status).toBe(409);
    expect(((await res.json()) as Body).error!.message).toMatch(/already started/);
  });

  it('refuses mixing a time change with other fields, and unknown slots', async () => {
    const id = await makeSlot(11 * 60, 12 * 60);
    expect((await patch(founder, id, { startMinuteIst: 660, capacity: 2 })).status).toBe(400);
    expect((await patch(founder, 'slt_nope', { startMinuteIst: 660 })).status).toBe(404);
  });

  it('slot PATCH capacity 2 is rejected', async () => {
    const id = await makeSlot(18 * 60, 19 * 60);
    const res = await patch(founder, id, { capacity: 2 });
    expect(res.status).toBe(400);
    expect(((await res.json()) as Body).error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Each slot seats one candidate.',
    });
  });

  it('slot PATCH capacity 1 is accepted', async () => {
    const id = await makeSlot(19 * 60, 20 * 60);
    const res = await patch(founder, id, { capacity: 1 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Body).data).toMatchObject({ capacity: 1, status: 'OPEN' });
  });

  it('is founders/co-founders only', async () => {
    const id = await makeSlot(1 * 60 + 15, 2 * 60 - 15 + 15, { label: 'Guarded' });
    expect((await patch(candidate, id, { startMinuteIst: 70 })).status).toBe(403);
    expect((await patch(interviewer, id, { startMinuteIst: 70 })).status).toBe(403);
  });
});
