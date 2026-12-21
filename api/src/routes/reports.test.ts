import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const FROM = '2026-01-01';
const TO = '2026-01-31';

async function slot(
  db: D1Database,
  id: string,
  dateIst: string,
  opts: { status?: string; capacity?: number; booked?: number; type?: string } = {},
) {
  await db
    .prepare(
      `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc)
     VALUES (?, ?, ?, ?, 60, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      dateIst,
      `${dateIst}T04:30:00.000Z`,
      `${dateIst}T05:30:00.000Z`,
      opts.capacity ?? 2,
      opts.booked ?? 1,
      opts.type ?? 'INTERVIEW',
      `Label ${id}`,
      opts.status ?? 'OPEN',
      `${dateIst}T00:00:00.000Z`,
    )
    .run();
}

async function booking(
  db: D1Database,
  id: string,
  slotId: string,
  status: string,
  attendance: string,
  interviewerId: string | null,
) {
  await db
    .prepare(
      `INSERT INTO bookings (id, slot_id, candidate_id, interviewer_id, status, attendance, topic_note, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, slotId, TEST_IDS.CANDIDATE_ID, interviewerId, status, attendance, '=HYPERLINK("x")', `idem-${id}`)
    .run();
}

describe('Reports routes (d1Adapter.getReport / exportReport)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founderToken: string;
  let candidateToken: string;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    founderToken = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    candidateToken = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);

    const I = TEST_IDS.INTERVIEWER_ID;
    await slot(db.db, 'slt_r1', '2026-01-03', { capacity: 2, booked: 1 });
    await slot(db.db, 'slt_r2', '2026-01-10', { capacity: 3, booked: 1 });
    await slot(db.db, 'slt_r3', '2026-01-17', { status: 'BLOCKED', capacity: 4, booked: 1 });
    await slot(db.db, 'slt_r4', '2026-01-24', { status: 'CANCELLED', capacity: 2, booked: 0 });
    await slot(db.db, 'slt_rb', '2026-01-24', { type: 'BREAK', capacity: 0, booked: 0 });
    await slot(db.db, 'slt_out', '2026-02-07', { capacity: 2, booked: 1 });

    await booking(db.db, 'bkg_r1', 'slt_r1', 'COMPLETED', 'PRESENT', I);
    await booking(db.db, 'bkg_r2', 'slt_r2', 'COMPLETED', 'LATE', I);
    await booking(db.db, 'bkg_r3', 'slt_r3', 'NO_SHOW', 'NO_SHOW', I);
    await booking(db.db, 'bkg_r4', 'slt_r1', 'CANCELLED', 'PENDING', null);
    await booking(db.db, 'bkg_out', 'slt_out', 'COMPLETED', 'PRESENT', I);
    // Pin the counters: a migration may maintain booked_count with triggers on booking insert.
    for (const [id, booked] of [
      ['slt_r1', 1],
      ['slt_r2', 1],
      ['slt_r3', 1],
      ['slt_r4', 0],
      ['slt_out', 1],
    ] as const) {
      await db.db.prepare('UPDATE interview_slots SET booked_count = ? WHERE id = ?').bind(booked, id).run();
    }

    const scores = JSON.stringify([{ criterionId: 'a', label: 'Approach', score: 4, maxScore: 5 }]);
    await db.db
      .prepare(
        `INSERT INTO evaluations (id, booking_id, interviewer_id, criteria_scores, overall_score, outcome, private_notes, candidate_feedback, is_published)
       VALUES (?, ?, ?, ?, ?, ?, 'secret note', 'Good job', ?)`,
      )
      .bind('evl_r1', 'bkg_r1', I, scores, 4, 'YES', 1)
      .run();
    await db.db
      .prepare(
        `INSERT INTO evaluations (id, booking_id, interviewer_id, criteria_scores, overall_score, outcome, private_notes, candidate_feedback, is_published)
       VALUES (?, ?, ?, ?, ?, ?, 'secret note', '', ?)`,
      )
      .bind('evl_r2', 'bkg_r2', I, scores, 3.5, 'MAYBE', 0)
      .run();
    await db.db
      .prepare(
        `INSERT INTO evaluations (id, booking_id, interviewer_id, criteria_scores, overall_score, outcome, private_notes, candidate_feedback, is_published)
       VALUES (?, ?, ?, ?, ?, ?, '', '', 1)`,
      )
      .bind('evl_out', 'bkg_out', I, scores, 1, 'NO')
      .run();
  });
  afterAll(() => db.close());

  const post = (path: string, token: string, body: unknown) =>
    app.request(authedRequest(path, token, { method: 'POST', body: JSON.stringify(body) }));

  describe('POST /api/reports', () => {
    it('is admin-only', async () => {
      const res = await post('/api/reports', candidateToken, { fromDateIst: FROM, toDateIst: TO });
      expect(res.status).toBe(403);
    });

    it('rejects an invalid range', async () => {
      expect((await post('/api/reports', founderToken, { fromDateIst: TO, toDateIst: FROM })).status).toBe(400);
      expect((await post('/api/reports', founderToken, { fromDateIst: 'yesterday', toDateIst: TO })).status).toBe(400);
      expect((await post('/api/reports', founderToken, { startDate: FROM, endDate: TO })).status).toBe(400);
    });

    it('returns a ReportDTO filtered by slot date (IST)', async () => {
      const res = await post('/api/reports', founderToken, { fromDateIst: FROM, toDateIst: TO });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: Record<string, unknown> };
      expect(body.ok).toBe(true);
      expect(body.data).toEqual({
        fromDateIst: FROM,
        toDateIst: TO,
        totalBookings: 4,
        bookingsByStatus: { CONFIRMED: 0, CANCELLED: 1, RESCHEDULED: 0, COMPLETED: 2, NO_SHOW: 1 },
        // Cancelled/rescheduled bookings never had a session, so they are left out of attendance.
        attendance: { PENDING: 0, PRESENT: 1, LATE: 1, NO_SHOW: 1, EXCUSED: 0 },
        outcomes: { STRONG_YES: 0, YES: 1, MAYBE: 1, NO: 0, NEEDS_FOLLOWUP: 0 },
        // slt_r1 capacity 2 + slt_r2 capacity 3 + blocked slt_r3 only its booked seat (1); cancelled/break excluded.
        seatsOffered: 6,
        seatsBooked: 3,
        averageScore: 3.8,
        interviewers: [
          {
            interviewerId: TEST_IDS.INTERVIEWER_ID,
            name: 'Test Interviewer',
            assigned: 3,
            completed: 2,
            evaluated: 2,
            averageScore: 3.8,
          },
        ],
      });
    });
  });

  describe('POST /api/reports/export', () => {
    it('is admin-only', async () => {
      const res = await post('/api/reports/export', candidateToken, {
        fromDateIst: FROM,
        toDateIst: TO,
        kind: 'bookings',
      });
      expect(res.status).toBe(403);
    });

    it('rejects an unknown kind', async () => {
      const res = await post('/api/reports/export', founderToken, { fromDateIst: FROM, toDateIst: TO, kind: 'users' });
      expect(res.status).toBe(400);
    });

    it('returns ExportDTO JSON for bookings (raw values; the client does formula-safe CSV)', async () => {
      const res = await post('/api/reports/export', founderToken, {
        fromDateIst: FROM,
        toDateIst: TO,
        kind: 'bookings',
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
      const body = (await res.json()) as {
        ok: boolean;
        data: { filename: string; headers: string[]; rows: unknown[][] };
      };
      expect(body.ok).toBe(true);
      expect(body.data.filename).toBe(`bookings_${FROM}_${TO}.csv`);
      expect(body.data.headers).toEqual([
        'Booking ID',
        'Date (IST)',
        'Slot',
        'Start (UTC)',
        'Candidate',
        'Candidate email',
        'Interviewer',
        'Status',
        'Attendance',
        'Topic',
        'Cancel reason',
      ]);
      expect(body.data.rows).toHaveLength(4);
      const r1 = body.data.rows.find((r) => r[0] === 'bkg_r1')!;
      expect(r1).toEqual([
        'bkg_r1',
        '2026-01-03',
        'Label slt_r1',
        '2026-01-03T04:30:00.000Z',
        'Test Candidate',
        'candidate@test.com',
        'Test Interviewer',
        'COMPLETED',
        'PRESENT',
        '=HYPERLINK("x")',
        '',
      ]);
    });

    it('exports evaluations without private notes', async () => {
      const res = await post('/api/reports/export', founderToken, {
        fromDateIst: FROM,
        toDateIst: TO,
        kind: 'evaluations',
      });
      const body = (await res.json()) as { data: { headers: string[]; rows: unknown[][] } };
      expect(body.data.headers).toEqual([
        'Evaluation ID',
        'Date (IST)',
        'Candidate',
        'Interviewer',
        'Overall (of 5)',
        'Outcome',
        'Scores',
        'Candidate feedback',
        'Published',
      ]);
      expect(body.data.rows).toHaveLength(2);
      const r1 = body.data.rows.find((r) => r[0] === 'evl_r1')!;
      expect(r1).toEqual([
        'evl_r1',
        '2026-01-03',
        'Test Candidate',
        'Test Interviewer',
        4,
        'YES',
        'Approach: 4/5',
        'Good job',
        'Yes',
      ]);
      expect(JSON.stringify(body.data)).not.toContain('secret note');
    });

    it('exports interviewer activity', async () => {
      const res = await post('/api/reports/export', founderToken, {
        fromDateIst: FROM,
        toDateIst: TO,
        kind: 'interviewers',
      });
      const body = (await res.json()) as { data: { headers: string[]; rows: unknown[][] } };
      expect(body.data.headers).toEqual(['Interviewer', 'Assigned', 'Completed', 'Scorecards', 'Average score (of 5)']);
      expect(body.data.rows).toEqual([['Test Interviewer', 3, 2, 2, 3.8]]);
    });

    it('audits each export with kind, range and row count but no PII', async () => {
      await db.db.prepare("DELETE FROM audit_logs WHERE action = 'reports.export'").run();
      await post('/api/reports/export', founderToken, { fromDateIst: FROM, toDateIst: TO, kind: 'bookings' });
      const audit = await db.db
        .prepare(
          "SELECT actor_id, entity_type, entity_id, summary, diff_sanitized FROM audit_logs WHERE action = 'reports.export'",
        )
        .first<{ actor_id: string; entity_type: string; entity_id: string; summary: string; diff_sanitized: string }>();
      expect(audit).toMatchObject({ actor_id: TEST_IDS.FOUNDER_ID, entity_type: 'reports', entity_id: 'bookings' });
      expect(audit!.summary).toContain('4 rows');
      expect(audit!.summary).toContain(FROM);
      expect(audit!.summary).toContain(TO);
      expect(JSON.parse(audit!.diff_sanitized)).toEqual({
        kind: 'bookings',
        fromDateIst: FROM,
        toDateIst: TO,
        rowCount: 4,
      });
      expect(audit!.summary + audit!.diff_sanitized).not.toMatch(/@|Candidate/);
    });
  });
});
