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

describe('Evaluations routes', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let interviewerToken: string;
  let founderToken: string;
  let candidateToken: string;
  let bookingId: string;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    interviewerToken = await insertSession(db.db, TEST_IDS.INTERVIEWER_ID, 'test-session-secret-at-least-32-chars');
    founderToken = await insertSession(db.db, TEST_IDS.FOUNDER_ID, 'test-session-secret-at-least-32-chars');
    candidateToken = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, 'test-session-secret-at-least-32-chars');

    // Create a booking with an already-started slot for evaluations
    const now = new Date();
    const pastStart = new Date(now.getTime() - 3600000).toISOString();
    const pastEnd = new Date(now.getTime() + 3600000).toISOString();
    const nextSat = getNextSaturday();

    await db.db
      .prepare(
        `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at)
       VALUES (?, ?, ?, ?, 60, 15, 2, 1, 'INTERVIEW', 'Past Slot', 'OPEN', ?, ?, ?)`,
      )
      .bind('slt_past000001', nextSat, pastStart, pastEnd, pastStart, now.toISOString(), now.toISOString())
      .run();

    bookingId = 'bkg_eval000001';
    await db.db
      .prepare(
        `INSERT INTO bookings (id, slot_id, candidate_id, interviewer_id, status, attendance, topic_note, cancel_reason, calendar_sync_status, idempotency_key, created_at, updated_at)
       VALUES (?, 'slt_past000001', ?, ?, 'CONFIRMED', 'PENDING', 'Test eval', '', 'NOT_STARTED', 'idem-eval-001', ?, ?)`,
      )
      .bind(bookingId, TEST_IDS.CANDIDATE_ID, TEST_IDS.INTERVIEWER_ID, now.toISOString(), now.toISOString())
      .run();
  });
  afterAll(() => db.close());

  describe('POST /api/evaluations', () => {
    it('saves scorecard', async () => {
      const res = await app.request(
        authedRequest('/api/evaluations', interviewerToken, {
          method: 'POST',
          body: JSON.stringify({
            bookingId,
            outcome: 'YES',
            scores: [
              { criterionId: 'problem_solving', score: 4 },
              { criterionId: 'fundamentals', score: 3 },
              { criterionId: 'communication', score: 5 },
              { criterionId: 'ownership', score: 4 },
            ],
            privateNotes: 'Good candidate',
            candidateFeedback: 'You did well overall, keep practicing data structures.',
          }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        data: { outcome: string; overallScore: number; isPublished: boolean };
      };
      expect(body.ok).toBe(true);
      expect(body.data.outcome).toBe('YES');
      expect(body.data.overallScore).toBeGreaterThan(0);
      expect(body.data.isPublished).toBe(false);
    });
  });

  describe('POST /api/evaluations/:id/publish', () => {
    it('publishes evaluation', async () => {
      // Get the evaluation ID
      const listRes = await app.request(authedRequest('/api/evaluations', interviewerToken));
      const listBody = (await listRes.json()) as { data: Array<{ id: string }> };
      const evalId = listBody.data[0]!.id;

      const res = await app.request(
        authedRequest(`/api/evaluations/${evalId}/publish`, founderToken, {
          method: 'POST',
          body: JSON.stringify({ publish: true }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: { isPublished: boolean; publishedAt: string | null } };
      expect(body.data.isPublished).toBe(true);
      expect(body.data.publishedAt).not.toBeNull();
    });
  });

  describe('RBAC enforcement', () => {
    it('CANDIDATE cannot access evaluations list', async () => {
      const res = await app.request(authedRequest('/api/evaluations', candidateToken));
      expect(res.status).toBe(403);
    });

    it('CANDIDATE cannot submit evaluations', async () => {
      const res = await app.request(
        authedRequest('/api/evaluations', candidateToken, {
          method: 'POST',
          body: JSON.stringify({
            bookingId: 'bkg_eval000001',
            outcome: 'YES',
            scores: [],
            privateNotes: '',
            candidateFeedback: '',
          }),
        }),
      );
      expect(res.status).toBe(403);
    });
  });
});
