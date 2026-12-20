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
  const stmts = items.map(item => {
    const key = [item.template, item.entityId, item.revision ?? 0, item.email].join('|');
    return db.prepare(
      `INSERT OR IGNORE INTO notifications (id, event_key, channel, recipient_email, template, payload, status, attempts, last_error, next_retry_at, sent_at)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', 0, '', NULL, NULL)`
    ).bind(
      generateId('ntf'),
      key,
      item.channel,
      item.email,
      item.template,
      JSON.stringify({ entityId: item.entityId }),
    );
  });
  await db.batch(stmts);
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
