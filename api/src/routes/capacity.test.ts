import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest } from '../test-helpers';

vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })));

const SECRET = 'test-session-secret-at-least-32-chars';
const SLOT = 'slt_test000001';

describe('Slot capacity enforcement', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  const tokens: string[] = [];

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    await db.db.prepare('UPDATE interview_slots SET capacity = 1 WHERE id = ?').bind(SLOT).run();
    const now = new Date().toISOString();
    for (let i = 0; i < 4; i++) {
      const id = `usr_race${String(i).padStart(7, '0')}`;
      await db.db.prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
         VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata', ?, ?)`,
      ).bind(id, `race${i}@test.com`, `Race ${i}`, now, now).run();
      tokens.push(await insertSession(db.db, id, SECRET));
    }
  });
  afterAll(() => db.close());

  it('database rejects a counter update past capacity', async () => {
    await expect(
      db.db.prepare('UPDATE interview_slots SET booked_count = capacity + 1 WHERE id = ?').bind(SLOT).run(),
    ).rejects.toThrow(/SLOT_FULL/);
  });

  it('concurrent bookings for the last seat: exactly one succeeds', async () => {
    const results = await Promise.all(tokens.map((t, i) => app.request(authedRequest('/api/bookings', t, {
      method: 'POST',
      body: JSON.stringify({ slotId: SLOT, idempotencyKey: `race-${i}`, topicNote: '' }),
    }))));
    const statuses = results.map(r => r.status);
    expect(statuses.filter(s => s === 201)).toHaveLength(1);
    expect(statuses.filter(s => s === 409)).toHaveLength(tokens.length - 1);

    const slot = await db.db.prepare('SELECT booked_count, status FROM interview_slots WHERE id = ?').bind(SLOT).first<{ booked_count: number; status: string }>();
    expect(slot?.booked_count).toBe(1);
    expect(slot?.status).toBe('FULL');
    const confirmed = await db.db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE slot_id = ? AND status = 'CONFIRMED'").bind(SLOT).first<{ n: number }>();
    expect(confirmed?.n).toBe(1);
  });
});
