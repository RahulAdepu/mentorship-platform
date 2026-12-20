import { generateId } from '../lib/crypto';

interface QueueItem {
  channel: 'EMAIL' | 'CALENDAR';
  template: string;
  entityId: string;
  email: string;
  revision?: number;
}

export async function enqueueNotifications(db: D1Database, items: QueueItem[]): Promise<void> {
  if (!items.length) return;
  for (const item of items) {
    const key = [item.template, item.entityId, item.revision ?? 0, item.email].join('|');
    try {
      await db.prepare(
        `INSERT OR IGNORE INTO notifications (id, event_key, channel, recipient_email, template, payload, status, attempts, last_error)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', 0, '')`
      ).bind(
        generateId('ntf'),
        key,
        item.channel,
        item.email,
        item.template,
        JSON.stringify({ entityId: item.entityId }),
      ).run();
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
