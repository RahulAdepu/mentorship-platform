import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import type { Env, ActorInfo } from '../env';
import { authorize } from '../middleware/rbac';
import { ok } from '../lib/response';
import { AppError } from '../lib/errors';
import { appendAudit } from '../db/audit';
import { getDb, type DrizzleDb } from '../db/drizzle';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo | null } };

// Wire shapes mirror ReportDTO / ExportDTO in src/types/domain.ts and the rules of the
// local adapter (src/services/adapters/localDevAdapter.ts buildReport/exportReport).

type ExportKind = 'bookings' | 'evaluations' | 'interviewers';
const EXPORT_KINDS: ExportKind[] = ['bookings', 'evaluations', 'interviewers'];

interface Range {
  fromDateIst: string;
  toDateIst: string;
}

interface InterviewerActivity {
  interviewerId: string;
  name: string;
  assigned: number;
  completed: number;
  evaluated: number;
  averageScore: number | null;
}

interface BookingRow {
  id: string;
  status: string;
  attendance: string;
  interviewer_id: string | null;
  interviewer_name: string | null;
  candidate_name: string;
  candidate_email: string;
  date_ist: string;
  label: string;
  start_utc: string;
  topic_note: string;
  cancel_reason: string;
}

interface EvaluationRow {
  id: string;
  booking_id: string;
  interviewer_id: string;
  interviewer_name: string;
  candidate_name: string;
  date_ist: string;
  overall_score: number;
  outcome: string;
  criteria_scores: string;
  candidate_feedback: string;
  is_published: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateIst(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function readRange(body: Record<string, unknown>): Range {
  const { fromDateIst, toDateIst } = body;
  if (!isValidDateIst(fromDateIst) || !isValidDateIst(toDateIst) || fromDateIst > toDateIst) {
    throw new AppError('VALIDATION_ERROR', 'Choose a valid date range.');
  }
  return { fromDateIst, toDateIst };
}

const average = (values: number[]) =>
  values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null;

/** Bookings and evaluations whose slot falls inside the IST date range. */
async function rangeData(db: DrizzleDb, { fromDateIst, toDateIst }: Range) {
  const bookings = await db.all<BookingRow>(sql`
    SELECT b.id, b.status, b.attendance, b.interviewer_id, ui.full_name AS interviewer_name,
           uc.full_name AS candidate_name, uc.email AS candidate_email,
           s.date_ist, s.label, s.start_utc, b.topic_note, b.cancel_reason
    FROM bookings b
    JOIN interview_slots s ON s.id = b.slot_id
    JOIN users uc ON uc.id = b.candidate_id
    LEFT JOIN users ui ON ui.id = b.interviewer_id
    WHERE s.date_ist >= ${fromDateIst} AND s.date_ist <= ${toDateIst}
    ORDER BY s.start_utc, b.created_at`);

  // Driven from the slots in range (CROSS JOIN fixes the join order in SQLite): without it the
  // planner scanned every evaluation ever written, whatever the range.
  const evaluations = await db.all<EvaluationRow>(sql`
    SELECT e.id, e.booking_id, e.interviewer_id, ui.full_name AS interviewer_name, uc.full_name AS candidate_name,
           s.date_ist, e.overall_score, e.outcome, e.criteria_scores, e.candidate_feedback, e.is_published
    FROM interview_slots s INDEXED BY idx_slots_date
    CROSS JOIN bookings b ON b.slot_id = s.id
    CROSS JOIN evaluations e ON e.booking_id = b.id
    JOIN users uc ON uc.id = b.candidate_id
    JOIN users ui ON ui.id = e.interviewer_id
    WHERE s.date_ist >= ${fromDateIst} AND s.date_ist <= ${toDateIst}
    ORDER BY s.start_utc, e.created_at`);

  return { bookings, evaluations };
}

async function buildReport(db: DrizzleDb, range: Range) {
  const { bookings, evaluations } = await rangeData(db, range);
  const seats = await db.get<{ offered: number | null; booked: number | null }>(sql`
    SELECT SUM(CASE WHEN status = 'BLOCKED' THEN booked_count ELSE capacity END) AS offered,
           SUM(booked_count) AS booked
    FROM interview_slots
    WHERE slot_type = 'INTERVIEW' AND status != 'CANCELLED'
      AND date_ist >= ${range.fromDateIst} AND date_ist <= ${range.toDateIst}`);

  const report = {
    fromDateIst: range.fromDateIst,
    toDateIst: range.toDateIst,
    totalBookings: bookings.length,
    bookingsByStatus: { CONFIRMED: 0, CANCELLED: 0, RESCHEDULED: 0, COMPLETED: 0, NO_SHOW: 0 } as Record<
      string,
      number
    >,
    attendance: { PENDING: 0, PRESENT: 0, LATE: 0, NO_SHOW: 0, EXCUSED: 0 } as Record<string, number>,
    outcomes: { STRONG_YES: 0, YES: 0, MAYBE: 0, NO: 0, NEEDS_FOLLOWUP: 0 } as Record<string, number>,
    // A blocked slot only ever offered the seats that were taken before it was blocked.
    seatsOffered: Number(seats?.offered ?? 0),
    seatsBooked: Number(seats?.booked ?? 0),
    averageScore: average(evaluations.map((e) => Number(e.overall_score))),
    interviewers: [] as InterviewerActivity[],
  };

  // Cancelled/rescheduled bookings never had a session, so they don't count towards attendance.
  const held = bookings.filter((b) => b.status !== 'CANCELLED' && b.status !== 'RESCHEDULED');
  for (const b of bookings) if (b.status in report.bookingsByStatus) report.bookingsByStatus[b.status]! += 1;
  for (const b of held) if (b.attendance in report.attendance) report.attendance[b.attendance]! += 1;
  for (const e of evaluations) if (e.outcome in report.outcomes) report.outcomes[e.outcome]! += 1;

  const names = new Map<string, string>();
  for (const b of held) if (b.interviewer_id) names.set(b.interviewer_id, b.interviewer_name ?? '');
  for (const e of evaluations) names.set(e.interviewer_id, e.interviewer_name);
  report.interviewers = Array.from(names, ([id, name]) => {
    const assigned = held.filter((b) => b.interviewer_id === id);
    const scored = evaluations.filter((e) => e.interviewer_id === id);
    return {
      interviewerId: id,
      name,
      assigned: assigned.length,
      completed: assigned.filter((b) => b.status === 'COMPLETED').length,
      evaluated: new Set(scored.map((e) => e.booking_id)).size,
      averageScore: average(scored.map((e) => Number(e.overall_score))),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));

  return { report, bookings, evaluations };
}

function scoresSummary(json: string): string {
  try {
    const scores = JSON.parse(json) as Array<{ label?: string; score?: number; maxScore?: number }>;
    return Array.isArray(scores)
      ? scores.map((s) => `${s.label ?? ''}: ${s.score ?? ''}/${s.maxScore ?? ''}`).join('; ')
      : '';
  } catch {
    return '';
  }
}

export function reportsRoutes() {
  const app = new Hono<HonoEnv>();

  app.post('/', async (c) => {
    const actor = c.get('actor')!;
    authorize(actor.role, 'reports.export');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const range = readRange(body ?? {});
    const { report } = await buildReport(getDb(c.env.DB), range);
    return ok(c, report);
  });

  // Returns ExportDTO JSON; the browser builds the CSV itself (src/lib/csv.ts, formula-safe),
  // so values here are raw and never pre-escaped.
  app.post('/export', async (c) => {
    const actor = c.get('actor')!;
    authorize(actor.role, 'reports.export');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const range = readRange(body ?? {});
    const kind = body?.kind as ExportKind;
    if (!EXPORT_KINDS.includes(kind)) throw new AppError('VALIDATION_ERROR', 'Unknown export type.');
    const db = getDb(c.env.DB);
    const { report, bookings, evaluations } = await buildReport(db, range);

    let headers: string[];
    let rows: Array<Array<string | number>>;
    if (kind === 'bookings') {
      headers = [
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
      ];
      rows = bookings.map((b) => [
        b.id,
        b.date_ist,
        b.label,
        b.start_utc,
        b.candidate_name,
        b.candidate_email,
        b.interviewer_name ?? '',
        b.status,
        b.attendance,
        b.topic_note,
        b.cancel_reason,
      ]);
    } else if (kind === 'evaluations') {
      // Private notes are left out on purpose: exported files travel further than the app does.
      headers = [
        'Evaluation ID',
        'Date (IST)',
        'Candidate',
        'Interviewer',
        'Overall (of 5)',
        'Outcome',
        'Scores',
        'Candidate feedback',
        'Published',
      ];
      rows = evaluations.map((e) => [
        e.id,
        e.date_ist,
        e.candidate_name,
        e.interviewer_name,
        Number(e.overall_score),
        e.outcome,
        scoresSummary(e.criteria_scores),
        e.candidate_feedback,
        e.is_published ? 'Yes' : 'No',
      ]);
    } else {
      headers = ['Interviewer', 'Assigned', 'Completed', 'Scorecards', 'Average score (of 5)'];
      rows = report.interviewers.map((i) => [i.name, i.assigned, i.completed, i.evaluated, i.averageScore ?? '']);
    }

    // Who exported what, for which range, and how much — no row contents.
    await appendAudit(
      db,
      actor,
      'reports.export',
      'reports',
      kind,
      `Exported ${rows.length} ${rows.length === 1 ? 'row' : 'rows'} (${range.fromDateIst} to ${range.toDateIst})`,
      { kind, fromDateIst: range.fromDateIst, toDateIst: range.toDateIst, rowCount: rows.length },
    );

    return ok(c, { filename: `${kind}_${range.fromDateIst}_${range.toDateIst}.csv`, headers, rows });
  });

  return app;
}
