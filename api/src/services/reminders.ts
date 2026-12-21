/**
 * "Your interview starts soon" reminders, enqueued by the cron trigger (every 5 minutes).
 *
 * Each run finds CONFIRMED bookings whose slot starts within the next `reminderLeadMinutes`
 * (system setting, default 120; 0 turns reminders off) and queues one email for the candidate and
 * one for the assigned interviewer. The event key
 *   booking.reminder:<bookingId>:<startUtc>:<recipient>
 * is UNIQUE in the notifications table, so overlapping or repeated runs queue each reminder once,
 * and a reschedule (a new booking on a new slot) gets its own reminder.
 *
 * Bookings made shortly before the reminder would fire get no reminder: their confirmation email
 * went out moments earlier. Precisely, a booking created after (start - lead - 30 min) is skipped,
 * e.g. with the default 2 h lead, anything booked less than 2.5 h before the interview.
 *
 * Cost: the slot range uses idx_slots_start (migration 0006) and bookings use idx_bookings_slot,
 * so a run reads only the slots starting in the window and their bookings (LIMIT 200), plus one
 * system_settings row.
 */
import { and, asc, eq, gt, lte } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';
import { enqueueNotifications, type QueueItem } from './notifications';

export const DEFAULT_REMINDER_LEAD_MINUTES = 120;
/** Skip the reminder when the booking was created less than this long before the reminder would fire. */
export const REMINDER_MIN_GAP_MINUTES = 30;
const BATCH_LIMIT = 200;

const cand = alias(schema.users, 'rem_cand');
const intv = alias(schema.users, 'rem_intv');
const slot = schema.interviewSlots;

export async function reminderLeadMinutes(db: DrizzleDb): Promise<number> {
  const row = await db
    .select({ value: schema.systemSettings.value })
    .from(schema.systemSettings)
    .where(eq(schema.systemSettings.key, 'reminderLeadMinutes'))
    .get();
  if (!row) return DEFAULT_REMINDER_LEAD_MINUTES;
  const n = Number(JSON.parse(row.value));
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_REMINDER_LEAD_MINUTES;
}

export function reminderEventKey(bookingId: string, startUtc: string, email: string): string {
  return `booking.reminder:${bookingId}:${startUtc}:${email.toLowerCase()}`;
}

export interface ReminderRunResult {
  leadMinutes: number;
  /** Bookings in the window. */
  due: number;
  /** New reminder rows queued this run (0 when a previous run already queued them). */
  enqueued: number;
  /** Bookings skipped because they were made too close to the reminder time. */
  recent: number;
}

export async function enqueueDueReminders(db: DrizzleDb, nowMs = Date.now()): Promise<ReminderRunResult> {
  const leadMinutes = await reminderLeadMinutes(db);
  if (leadMinutes <= 0) return { leadMinutes, due: 0, enqueued: 0, recent: 0 };

  const leadMs = leadMinutes * 60_000;
  const rows = await db
    .select({
      bookingId: schema.bookings.id,
      createdAt: schema.bookings.createdAt,
      startUtc: slot.startUtc,
      candidateEmail: cand.email,
      interviewerEmail: intv.email,
    })
    .from(slot)
    .innerJoin(schema.bookings, and(eq(schema.bookings.slotId, slot.id), eq(schema.bookings.status, 'CONFIRMED')))
    .innerJoin(cand, eq(schema.bookings.candidateId, cand.id))
    .leftJoin(intv, eq(schema.bookings.interviewerId, intv.id))
    .where(
      and(gt(slot.startUtc, new Date(nowMs).toISOString()), lte(slot.startUtc, new Date(nowMs + leadMs).toISOString())),
    )
    .orderBy(asc(slot.startUtc))
    .limit(BATCH_LIMIT)
    .all();

  const items: QueueItem[] = [];
  let recent = 0;
  for (const r of rows) {
    const startMs = new Date(r.startUtc).getTime();
    if (new Date(r.createdAt).getTime() > startMs - leadMs - REMINDER_MIN_GAP_MINUTES * 60_000) {
      recent++;
      continue;
    }
    const recipients: Array<[string, 'CANDIDATE' | 'INTERVIEWER']> = [[r.candidateEmail, 'CANDIDATE']];
    if (r.interviewerEmail) recipients.push([r.interviewerEmail, 'INTERVIEWER']);
    for (const [email, recipientRole] of recipients) {
      items.push({
        channel: 'EMAIL',
        template: 'booking.reminder',
        entityId: r.bookingId,
        email,
        payload: { recipientRole, startUtc: r.startUtc },
        eventKey: reminderEventKey(r.bookingId, r.startUtc, email),
      });
    }
  }
  const enqueued = await enqueueNotifications(db, items);
  return { leadMinutes, due: rows.length, enqueued, recent };
}
