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

/**
 * Insert statements for queue items (duplicates by event_key are ignored), for callers that put
 * them in the same D1 batch as the change they announce.
 */
export function notificationStatements(db: DrizzleDb, items: QueueItem[]) {
  return items.map((item) =>
    db
      .insert(schema.notifications)
      .values({
        id: generateId('ntf'),
        eventKey: item.eventKey ?? [item.template, item.entityId, item.revision ?? 0, item.email].join('|'),
        channel: item.channel,
        recipientEmail: item.email,
        template: item.template,
        payload: JSON.stringify({ entityId: item.entityId, ...item.payload }),
        status: 'PENDING',
        attempts: 0,
        lastError: '',
      })
      .onConflictDoNothing(),
  );
}

/** Queue notifications; duplicates (same event_key) are ignored. Returns how many rows were added. */
export async function enqueueNotifications(db: DrizzleDb, items: QueueItem[]): Promise<number> {
  if (!items.length) return 0;
  const stmts = notificationStatements(db, items);
  try {
    // One round trip for the whole list.
    const results = await db.batch(stmts as [(typeof stmts)[number], ...typeof stmts]);
    return results.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
  } catch {
    // A batch is all-or-nothing; fall back to one insert at a time so one bad row cannot drop the rest.
    let added = 0;
    for (const stmt of stmts) {
      try {
        added += (await stmt.run()).meta?.changes ?? 0;
      } catch {
        // duplicate event_key or invalid row — skip
      }
    }
    return added;
  }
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
  return releaseItemsFor(row?.email, bookingId);
}

/** As interviewerReleaseItems, for callers that already read the interviewer's e-mail address. */
export function releaseItemsFor(interviewerEmail: string | null | undefined, bookingId: string): QueueItem[] {
  if (!interviewerEmail) return [];
  return [
    {
      channel: 'EMAIL',
      template: 'booking.cancelled',
      entityId: bookingId,
      email: interviewerEmail,
      payload: { recipientRole: 'INTERVIEWER' },
    },
  ];
}
