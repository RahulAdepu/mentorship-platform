import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import {
  createTestApp,
  createTestDb,
  seedTestData,
  insertSession,
  authedRequest,
  TEST_IDS,
  getNextSaturday,
} from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

describe('Slots routes', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founderToken: string;
  let candidateToken: string;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    founderToken = await insertSession(db.db, TEST_IDS.FOUNDER_ID, 'test-session-secret-at-least-32-chars');
    candidateToken = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, 'test-session-secret-at-least-32-chars');
  });
  afterAll(() => db.close());

  describe('GET /api/slots', () => {
    it('returns slot list', async () => {
      const nextSat = getNextSaturday();
      const res = await app.request(authedRequest(`/api/slots?dateIst=${nextSat}`, candidateToken));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: Array<{ id: string; dateIst: string }> };
      expect(body.ok).toBe(true);
      expect(body.data.length).toBeGreaterThanOrEqual(2);
      expect(body.data[0]!.dateIst).toBe(nextSat);
    });
  });

  describe('GET /api/slots holders', () => {
    const secret = 'test-session-secret-at-least-32-chars';
    type Slot = { id: string; holderName: string | null; heldByMe: boolean };

    async function addCandidate(id: string, fullName: string, email: string, username: string) {
      const now = new Date().toISOString();
      await db.db
        .prepare(
          `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, username, created_at, updated_at)
           VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata', ?, ?, ?)`,
        )
        .bind(id, email, fullName, username, now, now)
        .run();
      return insertSession(db.db, id, secret);
    }

    async function list(token: string, slotId = 'slt_test000001') {
      const res = await app.request(authedRequest(`/api/slots?dateIst=${getNextSaturday()}`, token));
      expect(res.status).toBe(200);
      const text = await res.text();
      const slot = (JSON.parse(text) as { data: Slot[] }).data.find((s) => s.id === slotId)!;
      return { text, slot };
    }

    async function book(token: string, key: string, slotId = 'slt_test000001') {
      const res = await app.request(
        authedRequest('/api/bookings', token, {
          method: 'POST',
          body: JSON.stringify({ slotId, idempotencyKey: key }),
        }),
      );
      expect(res.status).toBe(201);
    }

    /** An empty two-seat copy of the seeded first slot, so a test does not share bookings with another. */
    async function addSlot(id: string, minute: number) {
      await db.db
        .prepare(
          `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at)
           SELECT ?, date_ist, date_ist || ?, end_utc, duration_min, buffer_min, 2, 0, slot_type, ?, 'OPEN', booking_deadline_utc, created_at, updated_at
           FROM interview_slots WHERE id = 'slt_test000001'`,
        )
        .bind(id, `T08:${minute}:00.000Z`, id)
        .run();
    }

    const bookedAt = (candidateId: string, createdAt: string) =>
      db.db.prepare('UPDATE bookings SET created_at = ? WHERE candidate_id = ?').bind(createdAt, candidateId).run();

    it('slot list exposes only the holder @username', async () => {
      expect((await list(candidateToken)).slot).toMatchObject({ holderName: null, heldByMe: false });

      const tony = await addCandidate('usr_tonystark01', 'Tony Stark', 'tony.holder@test.com', 'tony_dev');
      await book(tony, 'tony-key');

      const other = await list(candidateToken);
      expect(other.slot).toMatchObject({ holderName: '@tony_dev', heldByMe: false });
      expect(other.text).not.toContain('Stark');
      expect(other.text).not.toContain('tony.holder@test.com');
      expect(other.text).not.toContain('usr_tonystark01');

      expect((await list(tony)).slot).toMatchObject({ holderName: '@tony_dev', heldByMe: true });
    });

    it('names the earliest holder of a legacy two-seat slot and marks either holder as holding it', async () => {
      await addSlot('slt_legacy0001', 20);
      const happy = await addCandidate('usr_happyhogan1', 'Happy Hogan', 'happy.holder@test.com', 'happy_h');
      const pepper = await addCandidate('usr_pepperpot01', 'Pepper Potts', 'pepper.holder@test.com', 'pepper_p');
      await book(happy, 'happy-key', 'slt_legacy0001');
      await book(pepper, 'pepper-key', 'slt_legacy0001');
      // Pepper booked second but is recorded as the earlier booking: created_at decides, not insert order.
      await bookedAt('usr_happyhogan1', '2020-01-02T00:00:00.000Z');
      await bookedAt('usr_pepperpot01', '2020-01-01T00:00:00.000Z');

      const { slot, text } = await list(happy, 'slt_legacy0001');
      expect(slot).toMatchObject({ holderName: '@pepper_p', heldByMe: true });
      expect(text).not.toContain('Hogan');
      expect((await list(pepper, 'slt_legacy0001')).slot.heldByMe).toBe(true);
    });
  });

  describe('POST /api/slots/generate', () => {
    it('generates Saturday slots', async () => {
      // Pick a future Saturday that doesn't have slots yet
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 14);
      while (d.getUTCDay() !== 6) d.setUTCDate(d.getUTCDate() + 1);
      const futureSat = d.toISOString().slice(0, 10);

      const res = await app.request(
        authedRequest('/api/slots/generate', founderToken, {
          method: 'POST',
          body: JSON.stringify({ dateIst: futureSat }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: Array<{ slotType: string; label: string }> };
      expect(body.ok).toBe(true);
      expect(body.data.length).toBeGreaterThan(0);

      const interviews = body.data.filter((s) => s.slotType === 'INTERVIEW');
      const breaks = body.data.filter((s) => s.slotType === 'BREAK');
      expect(interviews.length).toBeGreaterThan(0);
      expect(breaks.length).toBeGreaterThan(0);
    });

    it('rejects non-Saturday dates', async () => {
      // Find a weekday
      const d = new Date();
      while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
      const weekday = d.toISOString().slice(0, 10);

      const res = await app.request(
        authedRequest('/api/slots/generate', founderToken, {
          method: 'POST',
          body: JSON.stringify({ dateIst: weekday }),
        }),
      );
      expect(res.status).toBe(400);
    });

    it('denies CANDIDATE from generating slots', async () => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 21);
      while (d.getUTCDay() !== 6) d.setUTCDate(d.getUTCDate() + 1);

      const res = await app.request(
        authedRequest('/api/slots/generate', candidateToken, {
          method: 'POST',
          body: JSON.stringify({ dateIst: d.toISOString().slice(0, 10) }),
        }),
      );
      expect(res.status).toBe(403);
    });
  });
});
