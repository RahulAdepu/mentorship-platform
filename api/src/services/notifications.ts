import { eq } from 'drizzle-orm';
import { generateId } from '../lib/crypto';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';
import type { RecipientRole } from './booking-email';

export interface QueueItem {
  channel: 'EMAIL' | 'CALENDAR';
  template: string;
  entityId: string;
  email: string;
  revision?: number;
  /** Extra payload fields stored next to entityId (e.g. recipientRole, startUtc). */
  payload?: { recipientRole?: RecipientRole; startUtc?: string };
  /** Overrides the default dedupe key (template|entityId|revision|email). */
  eventKey?: string;
}

/** Queue notifications; duplicates (same event_key) are ignored. Returns how many rows were added. */
export async function enqueueNotifications(db: DrizzleDb, items: QueueItem[]): Promise<number> {
  let added = 0;
  for (const item of items) {
    const key = item.eventKey ?? [item.template, item.entityId, item.revision ?? 0, item.email].join('|');
    try {
      const res = await db
        .insert(schema.notifications)
        .values({
          id: generateId('ntf'),
          eventKey: key,
          channel: item.channel,
          recipientEmail: item.email,
          template: item.template,
          payload: JSON.stringify({ entityId: item.entityId, ...item.payload }),
          status: 'PENDING',
          attempts: 0,
          lastError: '',
        })
        .onConflictDoNothing()
        .run();
      added += res.meta?.changes ?? 0;
    } catch {
      // duplicate event_key — skip
    }
  }
  return added;
}

export function notificationsForBooking(
  candidateEmail: string,
  bookingId: string,
  emailTemplate: string,
  bookingStatus: string,
  version?: number,
): QueueItem[] {
  const items: QueueItem[] = [];
  if (emailTemplate) {
    items.push({ channel: 'EMAIL', template: emailTemplate, entityId: bookingId, email: candidateEmail });
  }
  items.push({
    channel: 'CALENDAR',
    template: bookingStatus === 'CONFIRMED' ? 'calendar.upsert' : 'calendar.delete',
    entityId: bookingId,
    email: candidateEmail,
    revision: version,
  });
  return items;
}

/**
 * Tell the interviewer assigned to a booking that it is off their schedule (cancelled, rescheduled
 * or switched: the new booking starts unassigned). Empty when nobody was assigned.
 */
export async function interviewerReleaseItems(
  db: DrizzleDb,
  interviewerId: string | null | undefined,
  bookingId: string,
): Promise<QueueItem[]> {
  if (!interviewerId) return [];
  const row = await db
    .select({ email: schema.users.email })
    .from(schema.users)
    .where(eq(schema.users.id, interviewerId))
    .get();
  if (!row) return [];
  return [
    {
      channel: 'EMAIL',
      template: 'booking.cancelled',
      entityId: bookingId,
      email: row.email,
      payload: { recipientRole: 'INTERVIEWER' },
    },
  ];
}
