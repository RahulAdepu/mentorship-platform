import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDb } from '../test-helpers';
import { getDb } from '../db/drizzle';
import { processNotificationQueue } from './notifications';

// Each send yields to the event loop a few times, so two queue runs started together interleave
// the way a cron tick and an admin "Deliver now" can on real Workers.
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
  return new Response(JSON.stringify({ id: 'mock' }), { status: 200 });
});
vi.stubGlobal('fetch', fetchMock);

async function enqueue(db: D1Database, id: string, channel: 'EMAIL' | 'CALENDAR', createdAt: string) {
  await db
    .prepare(
      `INSERT INTO notifications (id, event_key, channel, recipient_email, template, created_at)
     VALUES (?, ?, ?, ?, 'booking.confirmed', ?)`,
    )
    .bind(id, `evt-${id}`, channel, `${id}@test.com`, createdAt)
    .run();
}

describe('processNotificationQueue: channel filter and row claiming', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;

  beforeEach(async () => {
    db = await createTestDb();
    fetchMock.mockClear();
  });
  afterEach(() => db.close());

  it('is not blocked by more than a batch of older CALENDAR rows', async () => {
    for (let i = 0; i < 60; i++) {
      await enqueue(
        db.db,
        `ntf_cal${String(i).padStart(2, '0')}`,
        'CALENDAR',
        `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`,
      );
    }
    await enqueue(db.db, 'ntf_mail', 'EMAIL', '2026-01-02T00:00:00.000Z');

    const result = await processNotificationQueue(getDb(db.db), { RESEND_API_KEY: 'test-key' });
    expect(result.sent).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const mail = await db.db
      .prepare('SELECT status FROM notifications WHERE id = ?')
      .bind('ntf_mail')
      .first<{ status: string }>();
    expect(mail!.status).toBe('SENT');

    // Calendar rows are left untouched for a future calendar integration.
    const cal = await db.db
      .prepare(
        "SELECT COUNT(*) AS n FROM notifications WHERE channel = 'CALENDAR' AND status = 'PENDING' AND attempts = 0",
      )
      .first<{ n: number }>();
    expect(cal!.n).toBe(60);
  });

  it('never sends the same row twice when two runs overlap (cron + Deliver now)', async () => {
    await enqueue(db.db, 'ntf_a', 'EMAIL', '2026-01-01T00:00:01.000Z');
    await enqueue(db.db, 'ntf_b', 'EMAIL', '2026-01-01T00:00:02.000Z');
    await enqueue(db.db, 'ntf_c', 'EMAIL', '2026-01-01T00:00:03.000Z');

    const [r1, r2] = await Promise.all([
      processNotificationQueue(getDb(db.db), { RESEND_API_KEY: 'test-key' }),
      processNotificationQueue(getDb(db.db), { RESEND_API_KEY: 'test-key' }),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(r1.sent + r2.sent).toBe(3);
    const rows = await db.db
      .prepare('SELECT status, attempts FROM notifications ORDER BY id')
      .all<{ status: string; attempts: number }>();
    expect(rows.results).toEqual([
      { status: 'SENT', attempts: 1 },
      { status: 'SENT', attempts: 1 },
      { status: 'SENT', attempts: 1 },
    ]);
  });

  it('skips a row another run has already claimed', async () => {
    await enqueue(db.db, 'ntf_x', 'EMAIL', '2026-01-01T00:00:01.000Z');
    // Simulate a claim by another run: attempt counted and leased into the future.
    await db.db
      .prepare("UPDATE notifications SET attempts = 1, next_retry_at = ? WHERE id = 'ntf_x'")
      .bind(new Date(Date.now() + 10 * 60_000).toISOString())
      .run();

    const result = await processNotificationQueue(getDb(db.db), { RESEND_API_KEY: 'test-key' });
    expect(result.sent).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
