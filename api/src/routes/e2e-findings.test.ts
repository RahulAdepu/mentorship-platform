/**
 * Regression tests for bugs found by the end-to-end API suite (api-e2e/).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createTestApp,
  createTestDb,
  seedTestData,
  insertSession,
  authedRequest,
  TEST_IDS,
  disableAutoAssign,
} from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';

type Json = { ok: boolean; data: Record<string, unknown>; error?: { code: string } };

describe('bugs found by the API e2e suite', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founder: string;
  let candidate: string;

  const call = async (token: string, path: string, method: string, body?: unknown, raw?: string) => {
    const res = await app.request(
      authedRequest(path, token, {
        method,
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    return { status: res.status, json: (await res.json()) as Json };
  };

  async function insertPastSlot(id: string) {
    const start = new Date(Date.now() - 3600_000).toISOString();
    const end = new Date(Date.now() + 1800_000).toISOString();
    await db.db
      .prepare(
        `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc)
         VALUES (?, '2026-01-03', ?, ?, 60, 15, 2, 0, 'INTERVIEW', 'Past', 'OPEN', ?)`,
      )
      .bind(id, start, end, start)
      .run();
  }

  beforeEach(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    // These tests are about manual assignment: new bookings must start with no interviewer.
    await disableAutoAssign(db.db);
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    candidate = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
  });
  afterEach(() => db.close());

  it('answers 400, not 500, for a null / non-object JSON body', async () => {
    for (const raw of ['null', '[1]', '"x"', '7']) {
      const otp = await app.request('/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: raw,
      });
      expect(otp.status).toBe(400);
      expect((await call(founder, '/api/users/invite', 'POST', undefined, raw)).status).toBe(400);
    }
  });

  it('treats a non-string email as invalid (400)', async () => {
    const res = await app.request('/auth/request-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ email: 123 }),
    });
    expect(res.status).toBe(400);
  });

  it('refuses transfer-ownership without a target (400, not 500)', async () => {
    const res = await call(founder, '/api/users/transfer-ownership', 'POST', {});
    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe('VALIDATION_ERROR');
  });

  it('refuses a non-numeric slot capacity (400, not 500)', async () => {
    for (const capacity of ['lots', {}]) {
      expect((await call(founder, '/api/slots/slt_test000001', 'PATCH', { capacity })).status).toBe(400);
    }
  });

  it('refuses an unknown preferred waitlist slot (400, not a foreign-key 500)', async () => {
    const res = await call(candidate, '/api/bookings/waitlist', 'POST', {
      targetDateIst: '2027-01-02',
      preferredSlotId: 'slt_nope',
    });
    expect(res.status).toBe(400);
  });

  it('manual booking: refuses a started slot and returns the full BookingDTO', async () => {
    await insertPastSlot('slt_past0001');
    const past = await call(founder, '/api/admin/bookings', 'POST', {
      candidateId: TEST_IDS.CANDIDATE_ID,
      slotId: 'slt_past0001',
    });
    expect(past.status).toBe(400);
    expect(past.json.error?.code).toBe('CUTOFF_PASSED');

    const res = await call(founder, '/api/admin/bookings', 'POST', {
      candidateId: TEST_IDS.CANDIDATE_ID,
      slotId: 'slt_test000001',
    });
    expect(res.status).toBe(201);
    expect(res.json.data).toMatchObject({
      slotDurationMin: 60,
      cancelReason: '',
      calendarSyncStatus: 'PENDING',
      rescheduledFromId: null,
      candidateEmail: 'candidate@test.com',
      interviewerId: null,
    });

    const assigned = await call(founder, `/api/admin/bookings/${res.json.data.id}/assign`, 'POST', {
      interviewerId: TEST_IDS.INTERVIEWER_ID,
    });
    expect(assigned.status).toBe(200);
    expect(assigned.json.data).toMatchObject({
      id: res.json.data.id,
      interviewerId: TEST_IDS.INTERVIEWER_ID,
      interviewerName: 'Test Interviewer',
      slotLabel: 'Slot 1',
    });
    const same = await call(founder, `/api/admin/bookings/${res.json.data.id}/assign`, 'POST', {
      interviewerId: TEST_IDS.INTERVIEWER_ID,
    });
    expect(same.json.data).toMatchObject({ id: res.json.data.id, interviewerId: TEST_IDS.INTERVIEWER_ID });
  });

  it('switch review returns the request DTO and never moves a booking into a started slot', async () => {
    const booking = await call(candidate, '/api/bookings', 'POST', {
      slotId: 'slt_test000001',
      idempotencyKey: 'k-sw',
    });
    expect(booking.status).toBe(201);
    await insertPastSlot('slt_past0002');

    const toPast = await call(candidate, '/api/bookings/switch-requests', 'POST', {
      requesterBookingId: booking.json.data.id,
      targetSlotId: 'slt_past0002',
      reason: 'earlier please',
    });
    const refused = await call(founder, `/api/admin/switch-requests/${toPast.json.data.id}/review`, 'POST', {
      decision: 'APPROVE',
    });
    expect(refused.status).toBe(400);
    expect(refused.json.error?.code).toBe('CUTOFF_PASSED');
    await call(candidate, `/api/bookings/switch-requests/${toPast.json.data.id}`, 'DELETE');

    const sw = await call(candidate, '/api/bookings/switch-requests', 'POST', {
      requesterBookingId: booking.json.data.id,
      targetSlotId: 'slt_test000002',
      reason: 'later please',
    });
    const approved = await call(founder, `/api/admin/switch-requests/${sw.json.data.id}/review`, 'POST', {
      decision: 'APPROVE',
    });
    expect(approved.status).toBe(200);
    expect(approved.json.data).toMatchObject({
      id: sw.json.data.id,
      status: 'APPROVED',
      requesterName: 'Test Candidate',
      targetSlotId: 'slt_test000002',
      reason: 'later please',
    });
  });

  it('assigned bookings carry the full BookingDTO fields', async () => {
    const res = await call(founder, '/api/admin/bookings', 'POST', {
      candidateId: TEST_IDS.CANDIDATE_ID,
      slotId: 'slt_test000001',
    });
    await call(founder, `/api/admin/bookings/${res.json.data.id}/assign`, 'POST', {
      interviewerId: TEST_IDS.FOUNDER_ID,
    });
    const list = await call(founder, '/api/evaluations/assigned', 'GET');
    expect(list.json.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ cancelReason: '', rescheduledFromId: null })]),
    );
  });

  it('retires older OTP codes once a newer one signs in', async () => {
    const codes: string[] = [];
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (_url, init) => {
      const text = JSON.parse(String((init as RequestInit).body)).text as string;
      codes.push(/(\d{6})/.exec(text)![1]!);
      return new Response('{}', { status: 200 });
    });
    const post = (path: string, body: unknown) =>
      app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify(body),
      });
    await post('/auth/request-otp', { email: 'candidate@test.com' });
    await post('/auth/request-otp', { email: 'candidate@test.com' });
    const [older, newer] = codes;
    const ok = await post('/auth/verify-otp', { email: 'candidate@test.com', code: newer, timezone: 'UTC' });
    expect(ok.status).toBe(200);
    if (older !== newer) {
      const reuse = await post('/auth/verify-otp', { email: 'candidate@test.com', code: older, timezone: 'UTC' });
      expect(reuse.status).toBe(401);
    }
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 }));
  });
});
