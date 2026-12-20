import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import type { Env, ActorInfo } from '../env';
import { authorize } from '../middleware/rbac';
import { ok } from '../lib/response';
import { AppError } from '../lib/errors';
import { sanitize } from '../lib/validate';
import { getDb } from '../db/drizzle';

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
    const db = getDb(c.env.DB);
    const endTs = end + 'T23:59:59Z';

    const bookings = await db.all<{ status: string; attendance: string; cnt: number }>(
      sql`SELECT status, attendance, COUNT(*) as cnt FROM bookings
          WHERE created_at >= ${start} AND created_at <= ${endTs} GROUP BY status, attendance`
    );

    const evals = await db.all<{ outcome: string; cnt: number; avg_score: number }>(
      sql`SELECT outcome, COUNT(*) as cnt, AVG(overall_score) as avg_score FROM evaluations
          WHERE created_at >= ${start} AND created_at <= ${endTs} AND is_published = 1 GROUP BY outcome`
    );

    const interviewerActivity = await db.all<{ full_name: string; email: string; eval_count: number; avg_score: number }>(
      sql`SELECT u.full_name, u.email, COUNT(e.id) as eval_count, AVG(e.overall_score) as avg_score
          FROM evaluations e JOIN users u ON e.interviewer_id = u.id
          WHERE e.created_at >= ${start} AND e.created_at <= ${endTs}
          GROUP BY e.interviewer_id ORDER BY eval_count DESC`
    );

    const totalBookings = bookings.reduce((s, r) => s + r.cnt, 0);
    const confirmedCount = bookings.filter(r => r.status === 'CONFIRMED').reduce((s, r) => s + r.cnt, 0);
    const cancelledCount = bookings.filter(r => r.status === 'CANCELLED').reduce((s, r) => s + r.cnt, 0);
    const attendedCount = bookings.filter(r => r.attendance === 'ATTENDED').reduce((s, r) => s + r.cnt, 0);
    const noShowCount = bookings.filter(r => r.attendance === 'NO_SHOW').reduce((s, r) => s + r.cnt, 0);

    return ok(c, {
      period: { startDate: start, endDate: end },
      bookings: { total: totalBookings, confirmed: confirmedCount, cancelled: cancelledCount, attended: attendedCount, noShow: noShowCount },
      evaluations: evals.map(r => ({ outcome: r.outcome, count: r.cnt, avgScore: r.avg_score })),
      interviewerActivity: interviewerActivity.map(r => ({ name: r.full_name, email: r.email, evalCount: r.eval_count, avgScore: r.avg_score })),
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
    const db = getDb(c.env.DB);
    const endTs = end + 'T23:59:59Z';

    let rows: Record<string, unknown>[] = [];
    let headers: string[] = [];

    if (exportType === 'bookings') {
      headers = ['ID', 'Date', 'Candidate', 'Interviewer', 'Status', 'Attendance', 'Created'];
      rows = await db.all<Record<string, unknown>>(
        sql`SELECT b.id, s.date_ist, uc.email as candidate_email, ui.email as interviewer_email,
                   b.status, b.attendance, b.created_at
            FROM bookings b JOIN interview_slots s ON b.slot_id = s.id
            JOIN users uc ON b.candidate_id = uc.id LEFT JOIN users ui ON b.interviewer_id = ui.id
            WHERE b.created_at >= ${start} AND b.created_at <= ${endTs} ORDER BY b.created_at DESC`
      );
    } else if (exportType === 'evaluations') {
      headers = ['ID', 'Booking', 'Interviewer', 'Score', 'Outcome', 'Published', 'Created'];
      rows = await db.all<Record<string, unknown>>(
        sql`SELECT e.id, e.booking_id, u.email as interviewer_email,
                   e.overall_score, e.outcome, e.is_published, e.created_at
            FROM evaluations e JOIN users u ON e.interviewer_id = u.id
            WHERE e.created_at >= ${start} AND e.created_at <= ${endTs} ORDER BY e.created_at DESC`
      );
    } else if (exportType === 'interviewers') {
      headers = ['Name', 'Email', 'Evaluations', 'Avg Score'];
      rows = await db.all<Record<string, unknown>>(
        sql`SELECT u.full_name, u.email, COUNT(e.id) as eval_count, AVG(e.overall_score) as avg_score
            FROM evaluations e JOIN users u ON e.interviewer_id = u.id
            WHERE e.created_at >= ${start} AND e.created_at <= ${endTs}
            GROUP BY e.interviewer_id ORDER BY eval_count DESC`
      );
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
