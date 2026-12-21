import { Hono } from 'hono';
import { eq, and, or, sql, asc, isNull, lte } from 'drizzle-orm';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize } from '../middleware/rbac';
import { sendEmail, emailApiUrl } from '../services/email';
import {
  BOOKING_TEMPLATES,
  appUrlFrom,
  loadBookingEmailContext,
  reminderSkipReason,
  renderBookingEmail,
  type RecipientRole,
} from '../services/booking-email';
import { getDb, type DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

const BACKOFF_MINUTES = [5, 15, 60, 240];
const MAX_ATTEMPTS = 4;

function toNotificationDTO(n: typeof schema.notifications.$inferSelect) {
  return {
    id: n.id,
    channel: n.channel,
    recipientEmail: n.recipientEmail,
    template: n.template,
    status: n.status,
    attempts: n.attempts,
    lastError: n.lastError || '',
    nextRetryAt: n.nextRetryAt || null,
    sentAt: n.sentAt || null,
    createdAt: n.createdAt,
  };
}

export function renderEmailBody(template: string): { subject: string; body: string } {
  switch (template) {
    case 'user.invited':
      return {
        subject: 'You have been invited to the Mentorship Platform',
        body: 'An account has been created for you. Sign in with this email address to get a one-time code.',
      };
    case 'booking.confirmed':
      return {
        subject: 'Interview confirmed',
        body: 'Your mentorship interview is confirmed.\nYou can reschedule or cancel in the app before the cutoff.',
      };
    case 'booking.rescheduled':
      return {
        subject: 'Interview moved',
        body: 'Your mentorship interview has a new time. Check the app for details.',
      };
    case 'booking.cancelled':
      return { subject: 'Interview cancelled', body: 'Your interview has been cancelled.' };
    case 'interviewer.assigned':
      return {
        subject: 'Interview assigned to you',
        body: 'You have been assigned an interview. Check the app for details.',
      };
    case 'waitlist.offered':
      return {
        subject: 'An interview seat may be available',
        body: 'A seat has opened. Book it in the app before it expires.',
      };
    case 'switch.rejected':
      return {
        subject: 'Your slot switch request was not approved',
        body: 'Your original interview time still stands.',
      };
    case 'evaluation.published':
      return {
        subject: 'Your interview feedback is ready',
        body: 'Feedback from your mentorship interview is now available. Sign in to read it.',
      };
    default:
      return { subject: `Notification: ${template}`, body: 'You have a new notification. Please sign in to the app.' };
  }
}

export interface ProcessResult {
  sent: number;
  failed: number;
  processed: number;
  skipped?: 'EMAIL_NOT_CONFIGURED';
  /** Reminders dropped at send time because the booking changed (only present when > 0). */
  obsolete?: number;
}

type Rendered = { skip: string } | { subject: string; text: string; html?: string };

/**
 * Build the email for a queued row. Booking templates are rendered from the booking as it is now
 * (a booking's slot time never changes); reminders whose booking was cancelled, moved, already
 * started or reassigned are skipped. Rows without a resolvable booking fall back to generic text.
 */
async function renderNotification(
  db: DrizzleDb,
  n: typeof schema.notifications.$inferSelect,
  appUrl: string | null,
  nowMs: number,
): Promise<Rendered> {
  if (BOOKING_TEMPLATES.has(n.template)) {
    let payload: { entityId?: unknown; recipientRole?: unknown; startUtc?: unknown } = {};
    try {
      payload = JSON.parse(n.payload || '{}') as typeof payload;
    } catch {
      /* legacy/garbled payload: generic text below */
    }
    const ctx = typeof payload.entityId === 'string' ? await loadBookingEmailContext(db, payload.entityId) : null;
    if (ctx) {
      const role: RecipientRole =
        payload.recipientRole === 'INTERVIEWER' || payload.recipientRole === 'CANDIDATE'
          ? payload.recipientRole
          : n.template === 'interviewer.assigned'
            ? 'INTERVIEWER'
            : 'CANDIDATE';
      if (n.template === 'booking.reminder') {
        const startUtc = typeof payload.startUtc === 'string' ? payload.startUtc : undefined;
        const reason = reminderSkipReason(ctx, role, n.recipientEmail, startUtc, nowMs);
        if (reason) return { skip: reason };
      }
      const email = renderBookingEmail(n.template, ctx, role, appUrl, nowMs);
      if (email) return email;
    } else if (n.template === 'booking.reminder') {
      return { skip: 'booking not found' };
    }
  }
  const generic = renderEmailBody(n.template);
  return { subject: generic.subject, text: appUrl ? `${generic.body}\n\n${appUrl}` : generic.body };
}

/**
 * Deliver due notifications (PENDING, or FAILED whose backoff has elapsed).
 * Shared by the admin "Deliver now" endpoint and the Worker's cron trigger.
 * Without a RESEND_API_KEY nothing is attempted, so queued mail is not burned
 * through its retry budget and dead-lettered before email is configured.
 */
export async function processNotificationQueue(
  db: DrizzleDb,
  mail: Partial<Pick<Env, 'RESEND_API_KEY' | 'EMAIL_FROM' | 'EMAIL_API_URL' | 'APP_ENV' | 'APP_URL' | 'CORS_ORIGIN'>>,
): Promise<ProcessResult> {
  const resendApiKey = mail.RESEND_API_KEY;
  if (!resendApiKey) return { sent: 0, failed: 0, processed: 0, skipped: 'EMAIL_NOT_CONFIGURED' };

  const now = new Date().toISOString();
  const isDue = () =>
    and(
      or(eq(schema.notifications.status, 'PENDING'), eq(schema.notifications.status, 'FAILED')),
      or(isNull(schema.notifications.nextRetryAt), lte(schema.notifications.nextRetryAt, now)),
    );
  // Only EMAIL is delivered here. CALENDAR rows wait for a calendar integration; selecting them
  // into the batch and skipping them let ~50 of them starve every email behind them.
  const due = await db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.channel, 'EMAIL'), isDue()))
    .orderBy(asc(schema.notifications.createdAt))
    .limit(50)
    .all();

  const appUrl = appUrlFrom(mail);
  let sent = 0,
    failed = 0,
    processed = 0,
    obsolete = 0;
  for (const n of due) {
    // Claim the row before sending. The cron trigger and the admin "Deliver now" can run at the
    // same time; the schema has no SENDING status, so the claim is a lease: bump `attempts` and push
    // `next_retry_at` 10 minutes out, but only if the row is still exactly as this run read it and
    // still due. Whoever changes the row owns it; anyone else sees 0 changes and skips it. If the
    // Worker dies mid-send the lease expires and the row is retried.
    const attempt = n.attempts + 1;
    const claim = await db
      .update(schema.notifications)
      .set({
        attempts: attempt,
        nextRetryAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.notifications.id, n.id),
          eq(schema.notifications.attempts, n.attempts),
          eq(schema.notifications.status, n.status),
          isDue(),
        ),
      )
      .run();
    if ((claim.meta?.changes ?? 0) !== 1) continue;
    processed++;

    try {
      const rendered = await renderNotification(db, n, appUrl, Date.now());
      if ('skip' in rendered) {
        // The schema has no SKIPPED status: close the row as SENT with no sent_at and say why.
        await db
          .update(schema.notifications)
          .set({ status: 'SENT', lastError: `SKIPPED: ${rendered.skip}`, nextRetryAt: null, updatedAt: now })
          .where(eq(schema.notifications.id, n.id))
          .run();
        obsolete++;
        continue;
      }
      await sendEmail(
        resendApiKey,
        n.recipientEmail,
        rendered.subject,
        rendered.text,
        mail.EMAIL_FROM || undefined,
        emailApiUrl(mail),
        rendered.html,
      );
      await db
        .update(schema.notifications)
        .set({
          status: 'SENT',
          lastError: '',
          nextRetryAt: null,
          sentAt: now,
          updatedAt: now,
        })
        .where(eq(schema.notifications.id, n.id))
        .run();
      sent++;
    } catch (err) {
      const dead = attempt >= MAX_ATTEMPTS;
      const backoffMin = BACKOFF_MINUTES[Math.min(attempt - 1, BACKOFF_MINUTES.length - 1)]!;
      const nextRetry = dead ? null : new Date(Date.now() + backoffMin * 60_000).toISOString();
      await db
        .update(schema.notifications)
        .set({
          status: dead ? 'DEAD_LETTER' : 'FAILED',
          lastError: String((err as Error).message).slice(0, 300),
          nextRetryAt: nextRetry,
          updatedAt: now,
        })
        .where(eq(schema.notifications.id, n.id))
        .run();
      failed++;
    }
  }

  return obsolete ? { sent, failed, processed, obsolete } : { sent, failed, processed };
}

export function notificationsRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'notifications.manage');
    const db = getDb(c.env.DB);
    const rows = await db
      .select()
      .from(schema.notifications)
      .orderBy(sql`created_at DESC`)
      .limit(200)
      .all();
    return ok(c, rows.map(toNotificationDTO));
  });

  app.post('/:id/retry', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'notifications.manage');
    const db = getDb(c.env.DB);
    const nId = c.req.param('id');

    const entry = await db.select().from(schema.notifications).where(eq(schema.notifications.id, nId)).get();
    if (!entry) throw new AppError('NOT_FOUND', 'Notification not found.');
    if (entry.status !== 'FAILED' && entry.status !== 'DEAD_LETTER') {
      throw new AppError('CONFLICT', 'Only failed notifications can be retried.');
    }

    const now = new Date().toISOString();
    await db
      .update(schema.notifications)
      .set({
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: null,
        updatedAt: now,
      })
      .where(eq(schema.notifications.id, nId))
      .run();

    await appendAudit(db, actor, 'notifications.retry', 'notifications', nId, `Requeued ${entry.template}`);

    const updated = await db.select().from(schema.notifications).where(eq(schema.notifications.id, nId)).get();
    return ok(c, toNotificationDTO(updated!));
  });

  app.post('/process', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'notifications.manage');
    const result = await processNotificationQueue(getDb(c.env.DB), c.env);
    return ok(c, result);
  });

  return app;
}
