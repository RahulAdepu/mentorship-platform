import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDb } from '../test-helpers';
import { getDb } from '../db/drizzle';
import { processNotificationQueue } from './notifications';

const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
  const to = JSON.parse(String(init?.body ?? '{}')).to?.[0] as string | undefined;
  if (to === 'bounce@test.com') return new Response('rejected', { status: 422 });
  return new Response(JSON.stringify({ id: 'mock' }), { status: 200 });
});
vi.stubGlobal('fetch', fetchMock);

async function enqueue(db: D1Database, id: string, channel: 'EMAIL' | 'CALENDAR', email: string) {
  await db
    .prepare(
      `INSERT INTO notifications (id, event_key, channel, recipient_email, template) VALUES (?, ?, ?, ?, 'booking.confirmed')`,
    )
    .bind(id, `evt-${id}`, channel, email)
    .run();
}

describe('processNotificationQueue (used by the cron trigger)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;

  beforeEach(async () => {
    db = await createTestDb();
    fetchMock.mockClear();
  });
  afterEach(() => db.close());

  it('sends due email notifications and schedules a retry for failures', async () => {
    await enqueue(db.db, 'ntf_ok', 'EMAIL', 'ok@test.com');
    await enqueue(db.db, 'ntf_bad', 'EMAIL', 'bounce@test.com');
    await enqueue(db.db, 'ntf_cal', 'CALENDAR', 'ok@test.com');

    const result = await processNotificationQueue(getDb(db.db), { RESEND_API_KEY: 'test-key' });
    // The CALENDAR row is not picked up: only EMAIL is delivered by this queue.
    expect(result).toEqual({ sent: 1, failed: 1, processed: 2 });

    const ok = await db.db
      .prepare('SELECT status, attempts, sent_at FROM notifications WHERE id = ?')
      .bind('ntf_ok')
      .first<{ status: string; attempts: number; sent_at: string | null }>();
    expect(ok).toMatchObject({ status: 'SENT', attempts: 1 });
    const sentFrom = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).from;
    expect(sentFrom).toBe('Mentorship Platform <onboarding@resend.dev>');
    expect(ok!.sent_at).toBeTruthy();

    const bad = await db.db
      .prepare('SELECT status, attempts, next_retry_at FROM notifications WHERE id = ?')
      .bind('ntf_bad')
      .first<{ status: string; attempts: number; next_retry_at: string | null }>();
    expect(bad).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(new Date(bad!.next_retry_at!).getTime()).toBeGreaterThan(Date.now());

    // The failed one is backing off, so an immediate second run sends nothing new.
    const again = await processNotificationQueue(getDb(db.db), { RESEND_API_KEY: 'test-key' });
    expect(again.sent).toBe(0);
    expect(again.failed).toBe(0);
  });

  it('does nothing (and burns no retries) when RESEND_API_KEY is not configured', async () => {
    await enqueue(db.db, 'ntf_wait', 'EMAIL', 'ok@test.com');

    const result = await processNotificationQueue(getDb(db.db), { RESEND_API_KEY: '' });
    expect(result).toEqual({ sent: 0, failed: 0, processed: 0, skipped: 'EMAIL_NOT_CONFIGURED' });
    expect(fetchMock).not.toHaveBeenCalled();

    const row = await db.db.prepare('SELECT status, attempts FROM notifications WHERE id = ?').bind('ntf_wait').first();
    expect(row).toMatchObject({ status: 'PENDING', attempts: 0 });
  });
});
