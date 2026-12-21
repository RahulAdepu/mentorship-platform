import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

describe('Bookings routes', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let candidateToken: string;
  let founderToken: string;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    candidateToken = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, 'test-session-secret-at-least-32-chars');
    founderToken = await insertSession(db.db, TEST_IDS.FOUNDER_ID, 'test-session-secret-at-least-32-chars');
  });
  afterAll(() => db.close());

  describe('POST /api/bookings', () => {
    it('creates a booking atomically', async () => {
      const res = await app.request(
        authedRequest('/api/bookings', candidateToken, {
          method: 'POST',
          body: JSON.stringify({
            slotId: 'slt_test000001',
            idempotencyKey: 'idem-key-001',
            topicNote: 'Test topic',
          }),
        }),
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as { ok: boolean; data: { id: string; status: string; slotId: string } };
      expect(body.ok).toBe(true);
      expect(body.data.status).toBe('CONFIRMED');
      expect(body.data.slotId).toBe('slt_test000001');
    });

    it('returns existing booking for duplicate idempotency key', async () => {
      const res = await app.request(
        authedRequest('/api/bookings', candidateToken, {
          method: 'POST',
          body: JSON.stringify({
            slotId: 'slt_test000001',
            idempotencyKey: 'idem-key-001',
            topicNote: 'Test topic again',
          }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: { status: string } };
      expect(body.ok).toBe(true);
      expect(body.data.status).toBe('CONFIRMED');
    });

    it('prevents double-booking (max active bookings)', async () => {
      const res = await app.request(
        authedRequest('/api/bookings', candidateToken, {
          method: 'POST',
          body: JSON.stringify({
            slotId: 'slt_test000002',
            idempotencyKey: 'idem-key-002',
            topicNote: 'Second booking',
          }),
        }),
      );
      expect(res.status).toBe(409);
      const body = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(body.error.code).toBe('DUPLICATE_BOOKING');
    });
  });

  describe('GET /api/bookings/mine', () => {
    it('returns own bookings', async () => {
      const res = await app.request(authedRequest('/api/bookings/mine', candidateToken));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: Array<{ id: string }> };
      expect(body.ok).toBe(true);
      expect(body.data.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('DELETE /api/bookings/:id', () => {
    it('cancels booking and frees slot', async () => {
      // Get the booking ID
      const listRes = await app.request(authedRequest('/api/bookings/mine', candidateToken));
      const listBody = (await listRes.json()) as { data: Array<{ id: string; status: string }> };
      const booking = listBody.data.find((b) => b.status === 'CONFIRMED');
      expect(booking).toBeDefined();

      const res = await app.request(
        authedRequest(`/api/bookings/${booking!.id}`, candidateToken, {
          method: 'DELETE',
          body: JSON.stringify({ reason: 'Test cancellation reason' }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: { status: string } };
      expect(body.data.status).toBe('CANCELLED');

      // Verify slot was freed — booked_count should be back to 0
      const slotRes = await app.request(
        authedRequest(
          '/api/slots?dateIst=' +
            (await db.db.prepare('SELECT date_ist FROM interview_slots WHERE id = ?').bind('slt_test000001').first())
              ?.date_ist,
          candidateToken,
        ),
      );
      const slotBody = (await slotRes.json()) as { data: Array<{ id: string; bookedCount: number }> };
      const slot = slotBody.data.find((s) => s.id === 'slt_test000001');
      expect(slot?.bookedCount).toBe(0);
    });
  });

  describe('POST /api/bookings (rebook after cancel)', () => {
    it('allows rebooking after cancellation', async () => {
      const res = await app.request(
        authedRequest('/api/bookings', candidateToken, {
          method: 'POST',
          body: JSON.stringify({
            slotId: 'slt_test000002',
            idempotencyKey: 'idem-key-003',
            topicNote: 'Rebooking after cancel',
          }),
        }),
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as { ok: boolean; data: { status: string; slotId: string } };
      expect(body.data.status).toBe('CONFIRMED');
      expect(body.data.slotId).toBe('slt_test000002');
    });
  });

  describe('GET /api/bookings (admin)', () => {
    it('requires admin permission', async () => {
      const res = await app.request(authedRequest('/api/bookings', candidateToken));
      expect(res.status).toBe(403);
    });

    it('returns all bookings for admin', async () => {
      const res = await app.request(authedRequest('/api/bookings', founderToken));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: Array<{ id: string }> };
      expect(body.ok).toBe(true);
      expect(body.data.length).toBeGreaterThanOrEqual(1);
    });
  });
});
