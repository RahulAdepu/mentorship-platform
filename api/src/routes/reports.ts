import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';
import { authorize } from '../middleware/rbac';
import { ok } from '../lib/response';
import { AppError } from '../lib/errors';
import { sanitize } from '../lib/validate';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo | null } };

export function reportsRoutes() {
  const app = new Hono<HonoEnv>();

  app.post('/report', async (c) => {
    const actor = c.get('actor')!;
    authorize(actor.role, 'reports.export');
    const body = await c.req.json<{ startDate: string; endDate: string }>();
    const start = sanitize(body.startDate, 30);
    const end = sanitize(body.endDate, 30);
    if (!start || !end) throw new AppError('VALIDATION_ERROR', 'startDate and endDate required');
    const db = c.env.DB;

    const bookings = await db.prepare(
      `SELECT status, attendance, COUNT(*) as cnt FROM bookings
       WHERE created_at >= ? AND created_at <= ? GROUP BY status, attendance`
    ).bind(start, end + 'T23:59:59Z').all();

    const evals = await db.prepare(
      `SELECT outcome, COUNT(*) as cnt, AVG(overall_score) as avg_score FROM evaluations
       WHERE created_at >= ? AND created_at <= ? AND is_published = 1 GROUP BY outcome`
    ).bind(start, end + 'T23:59:59Z').all();

    const interviewerActivity = await db.prepare(
      `SELECT u.full_name, u.email, COUNT(e.id) as eval_count, AVG(e.overall_score) as avg_score
       FROM evaluations e JOIN users u ON e.interviewer_id = u.id
       WHERE e.created_at >= ? AND e.created_at <= ?
       GROUP BY e.interviewer_id ORDER BY eval_count DESC`
    ).bind(start, end + 'T23:59:59Z').all();

    const totalBookings = (bookings.results || []).reduce((s, r) => s + (r.cnt as number), 0);
    const confirmedCount = (bookings.results || []).filter(r => r.status === 'CONFIRMED').reduce((s, r) => s + (r.cnt as number), 0);
    const cancelledCount = (bookings.results || []).filter(r => r.status === 'CANCELLED').reduce((s, r) => s + (r.cnt as number), 0);
    const attendedCount = (bookings.results || []).filter(r => r.attendance === 'ATTENDED').reduce((s, r) => s + (r.cnt as number), 0);
    const noShowCount = (bookings.results || []).filter(r => r.attendance === 'NO_SHOW').reduce((s, r) => s + (r.cnt as number), 0);

    return ok(c, {
      period: { startDate: start, endDate: end },
      bookings: { total: totalBookings, confirmed: confirmedCount, cancelled: cancelledCount, attended: attendedCount, noShow: noShowCount },
      evaluations: (evals.results || []).map(r => ({ outcome: r.outcome, count: r.cnt, avgScore: r.avg_score })),
      interviewerActivity: (interviewerActivity.results || []).map(r => ({
        name: r.full_name, email: r.email, evalCount: r.eval_count, avgScore: r.avg_score,
      })),
    });
  });

  app.post('/export', async (c) => {
    const actor = c.get('actor')!;
    authorize(actor.role, 'reports.export');
    const body = await c.req.json<{ type: string; startDate: string; endDate: string }>();
    const exportType = sanitize(body.type, 30);
    const start = sanitize(body.startDate, 30);
    const end = sanitize(body.endDate, 30);
    if (!exportType || !start || !end) throw new AppError('VALIDATION_ERROR', 'type, startDate, endDate required');
    const db = c.env.DB;

    let rows: Record<string, unknown>[] = [];
    let headers: string[] = [];

    if (exportType === 'bookings') {
      headers = ['ID', 'Date', 'Candidate', 'Interviewer', 'Status', 'Attendance', 'Created'];
      const result = await db.prepare(
        `SELECT b.id, s.date_ist, uc.email as candidate_email, ui.email as interviewer_email,
                b.status, b.attendance, b.created_at
         FROM bookings b
         JOIN interview_slots s ON b.slot_id = s.id
         JOIN users uc ON b.candidate_id = uc.id
         LEFT JOIN users ui ON b.interviewer_id = ui.id
         WHERE b.created_at >= ? AND b.created_at <= ?
         ORDER BY b.created_at DESC`
      ).bind(start, end + 'T23:59:59Z').all();
      rows = result.results as Record<string, unknown>[];
    } else if (exportType === 'evaluations') {
      headers = ['ID', 'Booking', 'Interviewer', 'Score', 'Outcome', 'Published', 'Created'];
      const result = await db.prepare(
        `SELECT e.id, e.booking_id, u.email as interviewer_email,
                e.overall_score, e.outcome, e.is_published, e.created_at
         FROM evaluations e JOIN users u ON e.interviewer_id = u.id
         WHERE e.created_at >= ? AND e.created_at <= ?
         ORDER BY e.created_at DESC`
      ).bind(start, end + 'T23:59:59Z').all();
      rows = result.results as Record<string, unknown>[];
    } else if (exportType === 'interviewers') {
      headers = ['Name', 'Email', 'Evaluations', 'Avg Score'];
      const result = await db.prepare(
        `SELECT u.full_name, u.email, COUNT(e.id) as eval_count, AVG(e.overall_score) as avg_score
         FROM evaluations e JOIN users u ON e.interviewer_id = u.id
         WHERE e.created_at >= ? AND e.created_at <= ?
         GROUP BY e.interviewer_id ORDER BY eval_count DESC`
      ).bind(start, end + 'T23:59:59Z').all();
      rows = result.results as Record<string, unknown>[];
    } else {
      throw new AppError('VALIDATION_ERROR', 'Invalid export type');
    }

    const csvLines = [headers.join(',')];
    for (const row of rows) {
      csvLines.push(Object.values(row).map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','));
    }

    return c.text(csvLines.join('\n'), 200, {
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="${exportType}-${start}-${end}.csv"`,
    });
  });

  return app;
}
