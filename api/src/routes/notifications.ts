import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize } from '../middleware/rbac';
import { sendEmail } from '../services/email';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

const BACKOFF_MINUTES = [5, 15, 60, 240];
const MAX_ATTEMPTS = 4;

function toNotificationDTO(n: Record<string, unknown>) {
  return {
    id: n.id as string,
    channel: n.channel as string,
    recipientEmail: n.recipient_email as string,
    template: n.template as string,
    status: n.status as string,
    attempts: Number(n.attempts ?? 0),
    lastError: (n.last_error as string) || '',
    nextRetryAt: (n.next_retry_at as string) || null,
    sentAt: (n.sent_at as string) || null,
    createdAt: n.created_at as string,
  };
}

function renderEmailBody(template: string, _payload: Record<string, unknown>, _db: D1Database): { subject: string; body: string } {
  switch (template) {
    case 'user.invited':
      return { subject: 'You have been invited to the Mentorship Platform', body: 'An account has been created for you. Sign in with this email address to get a one-time code.' };
    case 'booking.confirmed':
      return { subject: 'Interview confirmed', body: 'Your mentorship interview is confirmed.\nYou can reschedule or cancel in the app before the cutoff.' };
    case 'booking.rescheduled':
      return { subject: 'Interview moved', body: 'Your mentorship interview has a new time. Check the app for details.' };
    case 'booking.cancelled':
      return { subject: 'Interview cancelled', body: 'Your interview has been cancelled.' };
    case 'interviewer.assigned':
      return { subject: 'Interview assigned to you', body: 'You have been assigned an interview. Check the app for details.' };
    case 'waitlist.offered':
      return { subject: 'An interview seat may be available', body: 'A seat has opened. Book it in the app before it expires.' };
    case 'switch.rejected':
      return { subject: 'Your slot switch request was not approved', body: 'Your original interview time still stands.' };
    case 'evaluation.published':
      return { subject: 'Your interview feedback is ready', body: 'Feedback from your mentorship interview is now available. Sign in to read it.' };
    default:
      return { subject: `Notification: ${template}`, body: 'You have a new notification. Please sign in to the app.' };
  }
}

export function notificationsRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'notifications.manage');
    const rows = await c.env.DB.prepare(
      'SELECT * FROM notifications ORDER BY created_at DESC LIMIT 200'
    ).all();
    return ok(c, rows.results.map(toNotificationDTO));
  });

  app.post('/:id/retry', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'notifications.manage');
    const db = c.env.DB;
    const nId = c.req.param('id');

    const entry = await db.prepare('SELECT * FROM notifications WHERE id = ?').bind(nId).first();
    if (!entry) throw new AppError('NOT_FOUND', 'Notification not found.');
    if (entry.status !== 'FAILED' && entry.status !== 'DEAD_LETTER') {
      throw new AppError('CONFLICT', 'Only failed notifications can be retried.');
    }

    const now = new Date().toISOString();
    await db.prepare(
      "UPDATE notifications SET status = 'PENDING', attempts = 0, next_retry_at = NULL, updated_at = ? WHERE id = ?"
    ).bind(now, nId).run();

    await appendAudit(db, actor, 'notifications.retry', 'notifications', nId, `Requeued ${entry.template}`);

    const updated = await db.prepare('SELECT * FROM notifications WHERE id = ?').bind(nId).first();
    return ok(c, toNotificationDTO(updated!));
  });

  app.post('/process', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'notifications.manage');
    const db = c.env.DB;

    const now = new Date().toISOString();
    const due = await db.prepare(
      `SELECT * FROM notifications
       WHERE (status = 'PENDING' OR status = 'FAILED')
       AND (next_retry_at IS NULL OR next_retry_at <= ?)
       ORDER BY created_at ASC LIMIT 50`
    ).bind(now).all();

    let sent = 0, failed = 0;
    for (const n of due.results) {
      if (n.channel !== 'EMAIL') {
        // Calendar sync not yet implemented in D1 backend
        continue;
      }

      const attempt = Number(n.attempts ?? 0) + 1;
      const payload = JSON.parse((n.payload as string) || '{}');

      await db.prepare(
        'UPDATE notifications SET attempts = ?, next_retry_at = ?, updated_at = ? WHERE id = ?'
      ).bind(attempt, new Date(Date.now() + 10 * 60_000).toISOString(), now, n.id).run();

      try {
        const mail = renderEmailBody(n.template as string, payload, db);
        await sendEmail(c.env.RESEND_API_KEY, n.recipient_email as string, mail.subject, mail.body);
        await db.prepare(
          "UPDATE notifications SET status = 'SENT', last_error = '', next_retry_at = NULL, sent_at = ?, updated_at = ? WHERE id = ?"
        ).bind(now, now, n.id).run();
        sent++;
      } catch (err) {
        const dead = attempt >= MAX_ATTEMPTS;
        const backoffMin = BACKOFF_MINUTES[Math.min(attempt - 1, BACKOFF_MINUTES.length - 1)]!;
        const nextRetry = dead ? null : new Date(Date.now() + backoffMin * 60_000).toISOString();
        await db.prepare(
          'UPDATE notifications SET status = ?, last_error = ?, next_retry_at = ?, updated_at = ? WHERE id = ?'
        ).bind(dead ? 'DEAD_LETTER' : 'FAILED', String((err as Error).message).slice(0, 300), nextRetry, now, n.id).run();
        failed++;
      }
    }

    return ok(c, { sent, failed, processed: due.results.length });
  });

  return app;
}
