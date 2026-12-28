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

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const SLOT_1 = 'slt_test000001';
const SLOT_2 = 'slt_test000002';
const SLOT_3 = 'slt_test000003';

const RAM = 'usr_ramkumar001';
const TONY = 'usr_tonystark01';
const PRIYA = 'usr_priyashar01';

type SwitchDTO = {
  id: string;
  kind: string;
  status: string;
  requesterBookingId: string;
  counterpartyBookingId: string | null;
  counterpartyName: string | null;
  requesterShortName: string | null;
  expiresAt: string | null;
  targetSlotId: string | null;
};
type Envelope<T> = { ok: boolean; data: T; error?: { code: string; message: string } };

describe('Peer slot swaps', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let ram: string;
  let tony: string;
  let priya: string;
  let founder: string;

  beforeEach(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    const now = new Date().toISOString();
    for (const [id, email, name, username] of [
      [RAM, 'ram@test.com', 'Ram Kumar', 'ram_k'],
      [TONY, 'tony@test.com', 'Tony Stark', 'tony_dev'],
      [PRIYA, 'priya@test.com', 'Priya Sharma', 'priya_s'],
    ]) {
      await db.db
        .prepare(
          `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, username, created_at, updated_at)
           VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata', ?, ?, ?)`,
        )
        .bind(id, email, name, username, now, now)
        .run();
    }
    const sat = getNextSaturday();
    const start = new Date(sat + 'T08:00:00Z');
    await db.db
      .prepare(
        `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at)
         VALUES (?, ?, ?, ?, 60, 15, 1, 0, 'INTERVIEW', 'Slot 3', 'OPEN', ?, ?, ?)`,
      )
      .bind(
        SLOT_3,
        sat,
        start.toISOString(),
        new Date(start.getTime() + 3600_000).toISOString(),
        new Date(start.getTime() - 24 * 3600_000).toISOString(),
        now,
        now,
      )
      .run();
    await db.db.prepare('UPDATE interview_slots SET capacity = 1').run();
    ram = await insertSession(db.db, RAM, SECRET);
    tony = await insertSession(db.db, TONY, SECRET);
    priya = await insertSession(db.db, PRIYA, SECRET);
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
  });
  afterEach(() => db.close());

  async function book(token: string, slotId: string): Promise<string> {
    const res = await app.request(
      authedRequest('/api/bookings', token, {
        method: 'POST',
        body: JSON.stringify({ slotId, idempotencyKey: `k-${slotId}-${token}`, topicNote: `note ${slotId}` }),
      }),
    );
    expect(res.status).toBe(201);
    return ((await res.json()) as Envelope<{ id: string }>).data.id;
  }

  const createRequest = (token: string, requesterBookingId: string, targetSlotId: string, kind?: string) =>
    app.request(
      authedRequest('/api/bookings/switch-requests', token, {
        method: 'POST',
        body: JSON.stringify({ requesterBookingId, targetSlotId, reason: 'Please swap with me', kind }),
      }),
    );

  async function requestSwap(token: string, bookingId: string, slotId: string): Promise<SwitchDTO> {
    const res = await createRequest(token, bookingId, slotId, 'SWAP');
    expect(res.status).toBe(201);
    return ((await res.json()) as Envelope<SwitchDTO>).data;
  }

  const respond = (token: string, id: string, decision: string) =>
    app.request(
      authedRequest(`/api/bookings/switch-requests/${id}/respond`, token, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      }),
    );

  async function mine(token: string): Promise<SwitchDTO[]> {
    const res = await app.request(authedRequest('/api/bookings/switch-requests', token));
    return ((await res.json()) as Envelope<SwitchDTO[]>).data;
  }

  async function incoming(token: string): Promise<SwitchDTO[]> {
    const res = await app.request(authedRequest('/api/bookings/switch-requests/incoming', token));
    expect(res.status).toBe(200);
    return ((await res.json()) as Envelope<SwitchDTO[]>).data;
  }

  const bookingRow = (id: string) =>
    db.db
      .prepare('SELECT id, slot_id, candidate_id, status, rescheduled_from_id, topic_note FROM bookings WHERE id = ?')
      .bind(id)
      .first<{
        id: string;
        slot_id: string;
        candidate_id: string;
        status: string;
        rescheduled_from_id: string | null;
        topic_note: string;
      }>();

  const confirmedOf = (candidateId: string) =>
    db.db
      .prepare(
        "SELECT id, slot_id, rescheduled_from_id, topic_note FROM bookings WHERE candidate_id = ? AND status = 'CONFIRMED'",
      )
      .bind(candidateId)
      .first<{ id: string; slot_id: string; rescheduled_from_id: string | null; topic_note: string }>();

  const slotRow = (id: string) =>
    db.db
      .prepare('SELECT booked_count, status FROM interview_slots WHERE id = ?')
      .bind(id)
      .first<{ booked_count: number; status: string }>();

  const queued = (template: string, email: string) =>
    db.db
      .prepare('SELECT COUNT(*) AS n FROM notifications WHERE template = ? AND recipient_email = ?')
      .bind(template, email)
      .first<{ n: number }>();

  it('ram requests swap with tony', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    expect(swap.kind).toBe('SWAP');
    expect(swap.status).toBe('PENDING');
    expect(swap.counterpartyBookingId).toBe(tonyBooking);
    expect(swap.counterpartyName).toBe('@tony_dev');
    expect(swap.expiresAt).toBeTruthy();
    expect((await queued('swap.requested', 'tony@test.com'))?.n).toBe(1);

    // Ram's own list shows it as a swap.
    const plain = (await mine(ram)).find((r) => r.id === swap.id)!;
    expect(plain.kind).toBe('SWAP');
  });

  it('swap to an open slot is refused', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const res = await createRequest(ram, ramBooking, SLOT_2, 'SWAP');
    expect(res.status).toBe(400);
    const body = (await res.json()) as Envelope<null>;
    expect(body.error?.code).toBe('VALIDATION_ERROR');
    expect(body.error?.message).toBe('That slot has no one to swap with.');
  });

  it('swap to own slot is refused', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const res = await createRequest(ram, ramBooking, SLOT_1, 'SWAP');
    expect(res.status).toBe(400);
    expect(((await res.json()) as Envelope<null>).error?.code).toBe('VALIDATION_ERROR');
  });

  it('tony sees incoming request', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    const list = await incoming(tony);
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBe(swap.id);
    expect(list[0]!.counterpartyBookingId).toBe(tonyBooking);
    expect(list[0]!.requesterShortName).toBe('@ram_k');
    expect(JSON.stringify(list)).not.toContain('Ram Kumar');
    expect(JSON.stringify(list)).not.toContain('ram@test.com');
    expect(await incoming(ram)).toHaveLength(0);
  });

  it('ram cannot respond to his own request', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    const res = await respond(ram, swap.id, 'ACCEPT');
    expect(res.status).toBe(403);
    expect(((await res.json()) as Envelope<null>).error?.code).toBe('FORBIDDEN');
  });

  it('accept swaps the slots', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);

    const res = await respond(tony, swap.id, 'ACCEPT');
    expect(res.status).toBe(200);
    expect(((await res.json()) as Envelope<SwitchDTO>).data.status).toBe('APPROVED');

    const ramNow = await confirmedOf(RAM);
    const tonyNow = await confirmedOf(TONY);
    expect(ramNow?.slot_id).toBe(SLOT_2);
    expect(ramNow?.rescheduled_from_id).toBe(ramBooking);
    expect(ramNow?.topic_note).toBe(`note ${SLOT_1}`);
    expect(tonyNow?.slot_id).toBe(SLOT_1);
    expect(tonyNow?.rescheduled_from_id).toBe(tonyBooking);
    expect((await bookingRow(ramBooking))?.status).toBe('RESCHEDULED');
    expect((await bookingRow(tonyBooking))?.status).toBe('RESCHEDULED');
    for (const id of [SLOT_1, SLOT_2]) {
      const s = await slotRow(id);
      expect(s?.booked_count).toBe(1);
      expect(s?.status).toBe('FULL');
    }
    expect((await queued('booking.rescheduled', 'ram@test.com'))?.n).toBe(1);
    expect((await queued('booking.rescheduled', 'tony@test.com'))?.n).toBe(1);
    const audit = await db.db
      .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'switchRequests.swap' AND entity_id = ?")
      .bind(swap.id)
      .first<{ n: number }>();
    expect(audit?.n).toBe(1);
  });

  const LEGACY_MESSAGE = "This slot can't be swapped; ask an administrator.";
  const UNAVAILABLE_MESSAGE = "That slot can't be swapped right now.";
  const errorOf = async (res: Response) => ((await res.json()) as Envelope<null>).error;
  const setSlot = (id: string, set: string) =>
    db.db.prepare(`UPDATE interview_slots SET ${set} WHERE id = ?`).bind(id).run();

  it('a swap into a legacy two-booked slot is refused at create', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await setSlot(SLOT_2, 'capacity = 2');
    await book(tony, SLOT_2);
    await book(priya, SLOT_2);
    const res = await createRequest(ram, ramBooking, SLOT_2, 'SWAP');
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: 'VALIDATION_ERROR', message: LEGACY_MESSAGE });
  });

  it('a swap out of a legacy two-booked slot is refused at create', async () => {
    await setSlot(SLOT_1, 'capacity = 2');
    const ramBooking = await book(ram, SLOT_1);
    await book(priya, SLOT_1);
    await book(tony, SLOT_2);
    const res = await createRequest(ram, ramBooking, SLOT_2, 'SWAP');
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: 'VALIDATION_ERROR', message: LEGACY_MESSAGE });
    // An admin request is still possible.
    expect((await createRequest(ram, ramBooking, SLOT_2, 'ADMIN')).status).toBe(201);
  });

  it('accept is refused once a slot has become multi-seat, and nothing moves', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    await setSlot(SLOT_2, 'capacity = 2');
    const res = await respond(tony, swap.id, 'ACCEPT');
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: 'VALIDATION_ERROR', message: LEGACY_MESSAGE });
    expect((await confirmedOf(RAM))?.id).toBe(ramBooking);
    expect((await confirmedOf(TONY))?.id).toBe(tonyBooking);
  });

  it('a seat lost inside the accept batch (SLOT_FULL) is a 409, not a 500, and nothing moves', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    // Stand-in for a slot that shrank or filled between the checks and the batch.
    await db.db.exec(
      "CREATE TRIGGER trg_test_slot_full BEFORE INSERT ON bookings BEGIN SELECT RAISE(ABORT, 'SLOT_FULL'); END;",
    );
    const res = await respond(tony, swap.id, 'ACCEPT');
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toMatchObject({
      code: 'CONFLICT',
      message: 'One of the bookings changed. Refresh and try again.',
    });
    expect((await confirmedOf(RAM))?.id).toBe(ramBooking);
    expect((await confirmedOf(TONY))?.id).toBe(tonyBooking);
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('PENDING');
  });

  it('a swap with a BLOCKED slot is refused at create and at accept', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    await setSlot(SLOT_2, "status = 'BLOCKED'");
    const created = await createRequest(ram, ramBooking, SLOT_2, 'SWAP');
    expect(created.status).toBe(400);
    expect(await errorOf(created)).toMatchObject({ code: 'VALIDATION_ERROR', message: UNAVAILABLE_MESSAGE });

    await setSlot(SLOT_2, "status = 'FULL'");
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    await setSlot(SLOT_1, "status = 'BLOCKED'");
    const accepted = await respond(tony, swap.id, 'ACCEPT');
    expect(accepted.status).toBe(400);
    expect(await errorOf(accepted)).toMatchObject({ code: 'VALIDATION_ERROR', message: UNAVAILABLE_MESSAGE });
    expect((await confirmedOf(TONY))?.id).toBe(tonyBooking);
    // Declining still works.
    expect((await respond(tony, swap.id, 'DECLINE')).status).toBe(200);
  });

  it('every view of a swap carries both interview times', async () => {
    const times = async (id: string) =>
      db.db
        .prepare('SELECT start_utc, end_utc FROM interview_slots WHERE id = ?')
        .bind(id)
        .first<{ start_utc: string; end_utc: string }>();
    const [s1, s2] = await Promise.all([times(SLOT_1), times(SLOT_2)]);
    const expected = {
      currentSlotStartUtc: s1!.start_utc,
      currentSlotEndUtc: s1!.end_utc,
      targetSlotStartUtc: s2!.start_utc,
      targetSlotEndUtc: s2!.end_utc,
    };
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    expect(swap).toMatchObject(expected);
    expect((await incoming(tony))[0]).toMatchObject(expected);
    expect((await mine(ram))[0]).toMatchObject(expected);
    const admin = await app.request(authedRequest('/api/admin/switch-requests', founder));
    expect(admin.status).toBe(200);
    expect(((await admin.json()) as Envelope<SwitchDTO[]>).data[0]).toMatchObject(expected);
  });

  it('decline marks rejected and emails ram', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    const res = await respond(tony, swap.id, 'DECLINE');
    expect(res.status).toBe(200);
    expect(((await res.json()) as Envelope<SwitchDTO>).data.status).toBe('REJECTED');
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('REJECTED');
    expect((await queued('swap.declined', 'ram@test.com'))?.n).toBe(1);
    expect((await confirmedOf(RAM))?.slot_id).toBe(SLOT_1);
    expect(await incoming(tony)).toHaveLength(0);
  });

  it('respond after cutoff fails', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    await db.db
      .prepare('UPDATE interview_slots SET booking_deadline_utc = ? WHERE id = ?')
      .bind(new Date(Date.now() - 60_000).toISOString(), SLOT_2)
      .run();
    const res = await respond(tony, swap.id, 'ACCEPT');
    expect(res.status).toBe(400);
    const body = (await res.json()) as Envelope<null>;
    expect(body.error?.code).toBe('CUTOFF_PASSED');
    expect(body.error?.message).toBe('The swap window has closed.');
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('EXPIRED');
    expect(await incoming(tony)).toHaveLength(0);
    // Ram is free to ask for something else now.
    expect((await createRequest(ram, ramBooking, SLOT_3)).status).toBe(201);
  });

  it('cancelling counterparty booking expires incoming swaps', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    const cancel = await app.request(
      authedRequest(`/api/bookings/${tonyBooking}`, founder, {
        method: 'DELETE',
        body: JSON.stringify({ reason: 'Cannot make it' }),
      }),
    );
    expect(cancel.status).toBe(200);
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('EXPIRED');
    expect(await incoming(tony)).toHaveLength(0);
  });

  it('accepting one swap expires the others', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const priyaBooking = await book(priya, SLOT_3);
    const ramSwap = await requestSwap(ram, ramBooking, SLOT_2);
    const priyaSwap = await requestSwap(priya, priyaBooking, SLOT_2);
    expect(await incoming(tony)).toHaveLength(2);

    expect((await respond(tony, ramSwap.id, 'ACCEPT')).status).toBe(200);
    expect((await mine(priya)).find((r) => r.id === priyaSwap.id)?.status).toBe('EXPIRED');
    expect(await incoming(tony)).toHaveLength(0);
    const late = await respond(tony, priyaSwap.id, 'ACCEPT');
    expect(late.status).toBe(409);
  });

  it("accepting closes the counterparty's own open request", async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    const own = await createRequest(tony, tonyBooking, SLOT_3);
    expect(own.status).toBe(201);
    const tonyRequest = ((await own.json()) as Envelope<SwitchDTO>).data;
    expect(tonyRequest.kind).toBe('ADMIN');
    expect(tonyRequest.counterpartyBookingId).toBeNull();
    expect(tonyRequest.expiresAt).toBeNull();

    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    expect((await respond(tony, swap.id, 'ACCEPT')).status).toBe(200);
    expect((await mine(tony)).find((r) => r.id === tonyRequest.id)?.status).toBe('CANCELLED');
  });

  it('admin moving the counterparty expires incoming swaps', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    const own = ((await (await createRequest(tony, tonyBooking, SLOT_3)).json()) as Envelope<SwitchDTO>).data;
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    const review = await app.request(
      authedRequest(`/api/admin/switch-requests/${own.id}/review`, founder, {
        method: 'POST',
        body: JSON.stringify({ decision: 'APPROVE' }),
      }),
    );
    expect(review.status).toBe(200);
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('EXPIRED');
    expect(await incoming(tony)).toHaveLength(0);
  });

  it('accept after the request was withdrawn conflicts and changes nothing', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    await db.db.prepare("UPDATE slot_switch_requests SET status = 'CANCELLED' WHERE id = ?").bind(swap.id).run();
    const res = await respond(tony, swap.id, 'ACCEPT');
    expect(res.status).toBe(409);
    const body = (await res.json()) as Envelope<null>;
    expect(body.error?.code).toBe('CONFLICT');
    expect(body.error?.message).toBe('This request was already answered or withdrawn.');
    expect((await bookingRow(ramBooking))?.status).toBe('CONFIRMED');
    expect((await bookingRow(tonyBooking))?.status).toBe('CONFIRMED');
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('CANCELLED');
  });

  /** Makes the next approval's guarded update match no row (stand-in for a lost race). */
  const skipNextApproval = () =>
    db.db
      .prepare(
        `CREATE TRIGGER test_skip_approval BEFORE UPDATE OF status ON slot_switch_requests
         WHEN NEW.status = 'APPROVED' BEGIN SELECT RAISE(IGNORE); END`,
      )
      .run();

  /**
   * An app whose first big batch (the approval batch) is preceded by `sql`, committed on its own:
   * a withdrawal or other review that lands between the route's read and its batch.
   */
  function racedApp(sqlText: string, ...binds: unknown[]) {
    let armed = true;
    const raced = {
      ...db.db,
      async batch(stmts: D1PreparedStatement[]) {
        if (armed && stmts.length >= 5) {
          armed = false;
          await db.db
            .prepare(sqlText)
            .bind(...binds)
            .run();
        }
        return db.db.batch(stmts);
      },
    } as D1Database;
    return createTestApp(raced);
  }

  async function expectConflict(res: Response, message = 'This request was already answered or withdrawn.') {
    expect(res.status).toBe(409);
    const err = ((await res.json()) as Envelope<null>).error;
    expect(err?.code).toBe('CONFLICT');
    expect(err?.message).toBe(message);
  }

  for (const maxActive of [1, 2]) {
    it(`no swap happens when the approval does not land in the batch (max active ${maxActive})`, async () => {
      // With a limit of 2 the active-booking trigger would not stop a second booking, so only the
      // guarded audit row in the batch keeps a skipped approval from swapping anyone.
      await db.db
        .prepare(
          "INSERT OR REPLACE INTO system_settings (key, value, updated_by) VALUES ('maxActiveBookingsPerCandidate', ?, 'test')",
        )
        .bind(String(maxActive))
        .run();
      const ramBooking = await book(ram, SLOT_1);
      const tonyBooking = await book(tony, SLOT_2);
      const swap = await requestSwap(ram, ramBooking, SLOT_2);
      // The PENDING-guarded approval matches no row, so the guarded audit row fails NOT NULL and
      // the batch rolls back before either booking is touched.
      await skipNextApproval();
      await expectConflict(await respond(tony, swap.id, 'ACCEPT'));
      expect((await bookingRow(ramBooking))?.status).toBe('CONFIRMED');
      expect((await bookingRow(tonyBooking))?.status).toBe('CONFIRMED');
      expect((await confirmedOf(RAM))?.slot_id).toBe(SLOT_1);
      expect((await confirmedOf(TONY))?.slot_id).toBe(SLOT_2);
      const count = await db.db
        .prepare("SELECT COUNT(*) AS n FROM bookings WHERE status = 'CONFIRMED'")
        .first<{ n: number }>();
      expect(count?.n).toBe(2);
    });
  }

  it('accept racing a withdrawal returns CONFLICT and swaps nobody', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const tonyBooking = await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    const raced = racedApp("UPDATE slot_switch_requests SET status = 'CANCELLED' WHERE id = ?", swap.id);
    const res = await raced.request(
      authedRequest(`/api/bookings/switch-requests/${swap.id}/respond`, tony, {
        method: 'POST',
        body: JSON.stringify({ decision: 'ACCEPT' }),
      }),
    );
    await expectConflict(res);
    expect((await bookingRow(ramBooking))?.status).toBe('CONFIRMED');
    expect((await bookingRow(tonyBooking))?.status).toBe('CONFIRMED');
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('CANCELLED');
  });

  it('decline then accept conflicts', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    expect((await respond(tony, swap.id, 'DECLINE')).status).toBe(200);
    const res = await respond(tony, swap.id, 'ACCEPT');
    expect(res.status).toBe(409);
    expect(((await res.json()) as Envelope<null>).error?.code).toBe('CONFLICT');
    expect((await confirmedOf(RAM))?.slot_id).toBe(SLOT_1);
    expect((await queued('swap.declined', 'ram@test.com'))?.n).toBe(1);
  });

  it('withdrawing an answered request conflicts', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    expect((await respond(tony, swap.id, 'DECLINE')).status).toBe(200);
    const res = await app.request(authedRequest(`/api/bookings/switch-requests/${swap.id}`, ram, { method: 'DELETE' }));
    expect(res.status).toBe(409);
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('REJECTED');
  });

  it("incoming requests never carry the requester's ids", async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    await requestSwap(ram, ramBooking, SLOT_2);
    const text = JSON.stringify(await incoming(tony));
    expect(text).not.toContain(RAM);
    expect(text).not.toContain(ramBooking);
    // Ram's own view keeps them.
    const own = (await mine(ram))[0]!;
    expect(own.requesterBookingId).toBe(ramBooking);
  });

  it('an expired swap stays expired when the deadline moves later', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    const setDeadline = (iso: string) =>
      db.db.prepare('UPDATE interview_slots SET booking_deadline_utc = ? WHERE id = ?').bind(iso, SLOT_2).run();
    await setDeadline(new Date(Date.now() - 60_000).toISOString());
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('EXPIRED');

    await setDeadline(new Date(Date.now() + 48 * 3600_000).toISOString());
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('EXPIRED');
    expect(await incoming(tony)).toHaveLength(0);
    const res = await respond(tony, swap.id, 'ACCEPT');
    expect(res.status).toBe(400);
    expect(((await res.json()) as Envelope<null>).error?.code).toBe('CUTOFF_PASSED');
    // And Ram's new request is the only open one on his booking.
    expect((await createRequest(ram, ramBooking, SLOT_3)).status).toBe(201);
    const open = await db.db
      .prepare(
        "SELECT COUNT(*) AS n FROM slot_switch_requests WHERE requester_booking_id = ? AND status IN ('PENDING','COUNTERPARTY_ACCEPTED')",
      )
      .bind(ramBooking)
      .first<{ n: number }>();
    expect(open?.n).toBe(1);
  });

  it('second accept of the same request conflicts', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    expect((await respond(tony, swap.id, 'ACCEPT')).status).toBe(200);
    const again = await respond(tony, swap.id, 'ACCEPT');
    expect(again.status).toBe(409);
    expect(((await again.json()) as Envelope<null>).error?.code).toBe('CONFLICT');
  });

  it('admin cannot review a swap', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const swap = await requestSwap(ram, ramBooking, SLOT_2);
    const list = await app.request(authedRequest('/api/admin/switch-requests', founder));
    const rows = ((await list.json()) as Envelope<SwitchDTO[]>).data;
    const listed = rows.find((r) => r.id === swap.id)!;
    expect(listed.kind).toBe('SWAP');
    expect(listed.counterpartyName).toBe('Tony Stark');
    expect(listed.requesterShortName).toBe('@ram_k');
    for (const decision of ['APPROVE', 'REJECT']) {
      const review = await adminReview(swap.id, { decision, reviewNote: 'Not for admins' });
      expect(review.status).toBe(409);
      const body = (await review.json()) as Envelope<null>;
      expect(body.error?.code).toBe('CONFLICT');
      expect(body.error?.message).toBe('Candidates settle swaps themselves.');
    }
    expect((await mine(ram)).find((r) => r.id === swap.id)?.status).toBe('PENDING');
  });

  const adminReview = (id: string, body: Record<string, unknown>) =>
    app.request(
      authedRequest(`/api/admin/switch-requests/${id}/review`, founder, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    );

  async function adminRequest(token: string, bookingId: string, slotId: string): Promise<SwitchDTO> {
    const res = await createRequest(token, bookingId, slotId);
    expect(res.status).toBe(201);
    return ((await res.json()) as Envelope<SwitchDTO>).data;
  }

  it('admin approves request into a different free slot', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    // Ram asked for Tony's (taken) slot; the admin arranges free Slot 3 instead.
    const req = await adminRequest(ram, ramBooking, SLOT_2);
    const res = await adminReview(req.id, { decision: 'APPROVE', targetSlotId: SLOT_3 });
    expect(res.status).toBe(200);
    const dto = ((await res.json()) as Envelope<SwitchDTO>).data;
    expect(dto.status).toBe('APPROVED');
    expect(dto.targetSlotId).toBe(SLOT_3);
    const ramNow = await confirmedOf(RAM);
    expect(ramNow?.slot_id).toBe(SLOT_3);
    expect(ramNow?.rescheduled_from_id).toBe(ramBooking);
    expect((await bookingRow(ramBooking))?.status).toBe('RESCHEDULED');
    expect((await slotRow(SLOT_1))?.booked_count).toBe(0);
    expect((await slotRow(SLOT_3))?.status).toBe('FULL');
    expect((await confirmedOf(TONY))?.slot_id).toBe(SLOT_2);
    expect((await mine(ram)).find((r) => r.id === req.id)?.targetSlotId).toBe(SLOT_3);
    expect((await queued('booking.rescheduled', 'ram@test.com'))?.n).toBe(1);
    const audit = await db.db
      .prepare("SELECT diff_sanitized FROM audit_logs WHERE action = 'switchRequests.review' AND entity_id = ?")
      .bind(req.id)
      .first<{ diff_sanitized: string }>();
    expect(JSON.parse(audit!.diff_sanitized)).toEqual({
      requestedSlotId: SLOT_2,
      targetSlotId: SLOT_3,
      overridden: true,
    });
  });

  it('admin cannot approve into a full slot', async () => {
    const ramBooking = await book(ram, SLOT_1);
    await book(tony, SLOT_2);
    const req = await adminRequest(ram, ramBooking, SLOT_2);
    for (const body of [{ decision: 'APPROVE' }, { decision: 'APPROVE', targetSlotId: SLOT_2 }]) {
      const res = await adminReview(req.id, body);
      expect(res.status).toBe(409);
      const err = ((await res.json()) as Envelope<null>).error;
      expect(err?.code).toBe('SLOT_FULL');
      expect(err?.message).toBe('Target slot is unavailable.');
    }
    // A slot that already started is refused too (CUTOFF_PASSED, as before).
    await db.db
      .prepare('UPDATE interview_slots SET start_utc = ? WHERE id = ?')
      .bind(new Date(Date.now() - 60_000).toISOString(), SLOT_3)
      .run();
    const started = await adminReview(req.id, { decision: 'APPROVE', targetSlotId: SLOT_3 });
    expect(((await started.json()) as Envelope<null>).error?.code).toBe('CUTOFF_PASSED');
    expect((await confirmedOf(RAM))?.slot_id).toBe(SLOT_1);
    expect((await mine(ram)).find((r) => r.id === req.id)?.status).toBe('PENDING');
  });

  it("admin cannot approve into the candidate's own slot", async () => {
    const ramBooking = await book(ram, SLOT_1);
    const req = await adminRequest(ram, ramBooking, SLOT_2);
    const res = await adminReview(req.id, { decision: 'APPROVE', targetSlotId: SLOT_1 });
    expect(res.status).toBe(400);
    expect(((await res.json()) as Envelope<null>).error?.code).toBe('VALIDATION_ERROR');
  });

  it('admin review of a withdrawn request conflicts and sends nothing', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const req = await adminRequest(ram, ramBooking, SLOT_2);
    await db.db.prepare("UPDATE slot_switch_requests SET status = 'CANCELLED' WHERE id = ?").bind(req.id).run();
    for (const body of [{ decision: 'APPROVE' }, { decision: 'REJECT', reviewNote: 'No seats left' }]) {
      const res = await adminReview(req.id, body);
      expect(res.status).toBe(409);
      expect(((await res.json()) as Envelope<null>).error?.code).toBe('CONFLICT');
    }
    expect((await confirmedOf(RAM))?.slot_id).toBe(SLOT_1);
    expect((await queued('switch.rejected', 'ram@test.com'))?.n).toBe(0);
  });

  it('admin approval that does not land moves nobody', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const req = await adminRequest(ram, ramBooking, SLOT_2);
    await skipNextApproval();
    await expectConflict(await adminReview(req.id, { decision: 'APPROVE' }));
    expect((await bookingRow(ramBooking))?.status).toBe('CONFIRMED');
    expect((await slotRow(SLOT_2))?.booked_count).toBe(0);
  });

  for (const [label, sqlText] of [
    ['a withdrawal', "UPDATE slot_switch_requests SET status = 'CANCELLED' WHERE id = ?"],
    ['another admin rejecting', "UPDATE slot_switch_requests SET status = 'REJECTED' WHERE id = ?"],
  ] as const) {
    it(`admin approval racing ${label} returns CONFLICT`, async () => {
      const ramBooking = await book(ram, SLOT_1);
      const req = await adminRequest(ram, ramBooking, SLOT_2);
      const raced = racedApp(sqlText, req.id);
      const res = await raced.request(
        authedRequest(`/api/admin/switch-requests/${req.id}/review`, founder, {
          method: 'POST',
          body: JSON.stringify({ decision: 'APPROVE' }),
        }),
      );
      await expectConflict(res);
      expect((await bookingRow(ramBooking))?.status).toBe('CONFIRMED');
      expect((await confirmedOf(RAM))?.slot_id).toBe(SLOT_1);
      expect((await queued('booking.rescheduled', 'ram@test.com'))?.n).toBe(0);
    });
  }

  it('two admins approving at once: one moves the candidate, the other gets CONFLICT', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const req = await adminRequest(ram, ramBooking, SLOT_2);
    const results = await Promise.all([
      adminReview(req.id, { decision: 'APPROVE' }),
      adminReview(req.id, { decision: 'APPROVE', targetSlotId: SLOT_3 }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(((await loser.json()) as Envelope<null>).error?.code).toBe('CONFLICT');
    const confirmed = await db.db
      .prepare("SELECT COUNT(*) AS n FROM bookings WHERE candidate_id = ? AND status = 'CONFIRMED'")
      .bind(RAM)
      .first<{ n: number }>();
    expect(confirmed?.n).toBe(1);
  });

  it('admin cannot approve into a blocked slot or a break', async () => {
    const ramBooking = await book(ram, SLOT_1);
    const req = await adminRequest(ram, ramBooking, SLOT_2);
    await db.db.prepare("UPDATE interview_slots SET status = 'BLOCKED' WHERE id = ?").bind(SLOT_3).run();
    const sat = getNextSaturday();
    const start = new Date(sat + 'T10:00:00Z');
    const now = new Date().toISOString();
    await db.db
      .prepare(
        `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at)
         VALUES ('slt_break00001', ?, ?, ?, 60, 15, 0, 0, 'BREAK', 'Break', 'BLOCKED', ?, ?, ?)`,
      )
      .bind(sat, start.toISOString(), new Date(start.getTime() + 3600_000).toISOString(), start.toISOString(), now, now)
      .run();
    for (const targetSlotId of [SLOT_3, 'slt_break00001']) {
      const res = await adminReview(req.id, { decision: 'APPROVE', targetSlotId });
      expect(res.status).toBe(409);
      const err = ((await res.json()) as Envelope<null>).error;
      expect(err?.code).toBe('SLOT_FULL');
      expect(err?.message).toBe('Target slot is unavailable.');
    }
    expect((await confirmedOf(RAM))?.slot_id).toBe(SLOT_1);
  });
});
