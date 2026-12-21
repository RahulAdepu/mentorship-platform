import { generateId } from '../lib/crypto';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';

interface QueueItem {
  channel: 'EMAIL' | 'CALENDAR';
  template: string;
  entityId: string;
  email: string;
  revision?: number;
}

export async function enqueueNotifications(db: DrizzleDb, items: QueueItem[]): Promise<void> {
  if (!items.length) return;
  for (const item of items) {
    const key = [item.template, item.entityId, item.revision ?? 0, item.email].join('|');
    try {
      await db
        .insert(schema.notifications)
        .values({
          id: generateId('ntf'),
          eventKey: key,
          channel: item.channel,
          recipientEmail: item.email,
          template: item.template,
          payload: JSON.stringify({ entityId: item.entityId }),
          status: 'PENDING',
          attempts: 0,
          lastError: '',
        })
        .onConflictDoNothing()
        .run();
    } catch {
      // duplicate event_key — skip
    }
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
