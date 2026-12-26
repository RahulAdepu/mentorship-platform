import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, seedTestData, TEST_IDS } from '../test-helpers';
import { getDb } from '../db/drizzle';
import { loadSettings } from './settings';
import { runScheduled, RETENTION_CRON } from '../scheduled';
import type { Env } from '../env';
import { claimDailyRetention, RETENTION, RETENTION_SETTING_KEY, runDailyRetention, runRetention } from './retention';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const DAY = 24 * 60 * 60 * 1000;
// A fixed "now" inside the daily window (03:00 UTC on the hour).
const NOW = new Date('2026-12-26T03:00:00.000Z');
const ago = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * DAY + extraMs).toISOString();
/** Just past the cutoff (deleted) and just inside it (kept). */
const OUTSIDE = (days: number) => ago(days, -60_000);
const INSIDE = (days: number) => ago(days, 60_000);

type TestDb = Awaited<ReturnType<typeof createTestDb>>;
let t: TestDb;
let seq = 0;

async function session(opts: { expiresAt: string; revokedAt?: string | null }) {
  const id = `tok_${++seq}`;
  await t.db
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, revoked_at) VALUES (?, ?, ?, ?)')
    .bind(id, TEST_IDS.CANDIDATE_ID, opts.expiresAt, opts.revokedAt ?? null)
    .run();
  return id;
}
async function otp(opts: { expiresAt: string; consumedAt?: string | null }) {
  const id = `chl_${++seq}`;
  await t.db
    .prepare(
      'INSERT INTO auth_challenges (id, email, code_hash, expires_at, consumed_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(id, 'a@test.com', 'h', opts.expiresAt, opts.consumedAt ?? null, opts.expiresAt)
    .run();
  return id;
}
async function notification(opts: { status: string; at: string; sentAt?: string | null; lastError?: string }) {
  const id = `ntf_${++seq}`;
  await t.db
    .prepare(
      `INSERT INTO notifications (id, event_key, channel, recipient_email, template, status, last_error, sent_at, created_at, updated_at)
       VALUES (?, ?, 'EMAIL', 'a@test.com', 'x', ?, ?, ?, ?, ?)`,
    )
    .bind(id, `ev_${id}`, opts.status, opts.lastError ?? '', opts.sentAt ?? null, opts.at, opts.at)
    .run();
  return id;
}
async function audit(at: string, severity = 'CRITICAL') {
  const id = `aud_${++seq}`;
  await t.db
    .prepare(
      `INSERT INTO audit_logs (id, timestamp_utc, actor_id, actor_role, action, entity_type, entity_id, severity)
       VALUES (?, ?, 'u', 'FOUNDER', 'users.updateRole', 'user', 'u', ?)`,
    )
    .bind(id, at, severity)
    .run();
  return id;
}
async function exists(table: string, col: string, id: string) {
  return (await t.db.prepare(`SELECT 1 AS x FROM ${table} WHERE ${col} = ?`).bind(id).first()) !== null;
}
async function count(table: string, where = '1=1') {
  return (await t.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first<{ n: number }>())!.n;
}

beforeEach(async () => {
  t = await createTestDb();
  await seedTestData(t.db);
});
afterEach(() => t.close());

describe('runRetention boundaries', () => {
  it('sessions: expired or revoked more than 30 days ago go; recent ones stay', async () => {
    const d = RETENTION.sessionsDays;
    const oldExpired = await session({ expiresAt: OUTSIDE(d) });
    const recentExpired = await session({ expiresAt: INSIDE(d) });
    const oldRevoked = await session({ expiresAt: ago(-1), revokedAt: OUTSIDE(d) });
    const recentRevoked = await session({ expiresAt: ago(-1), revokedAt: INSIDE(d) });
    const live = await session({ expiresAt: ago(-3) });
    const res = await runRetention(getDb(t.db), NOW);
    expect(res.deleted.sessions).toBe(2);
    expect(await exists('sessions', 'token_hash', oldExpired)).toBe(false);
    expect(await exists('sessions', 'token_hash', oldRevoked)).toBe(false);
    expect(await exists('sessions', 'token_hash', recentExpired)).toBe(true);
    expect(await exists('sessions', 'token_hash', recentRevoked)).toBe(true);
    expect(await exists('sessions', 'token_hash', live)).toBe(true);
  });

  it('OTP codes: expired or used more than 7 days ago go', async () => {
    const d = RETENTION.otpCodesDays;
    const oldExpired = await otp({ expiresAt: OUTSIDE(d) });
    const recent = await otp({ expiresAt: INSIDE(d) });
    const oldUsed = await otp({ expiresAt: INSIDE(d), consumedAt: OUTSIDE(d) });
    const recentUsed = await otp({ expiresAt: INSIDE(d), consumedAt: INSIDE(d) });
    const res = await runRetention(getDb(t.db), NOW);
    expect(res.deleted.otpCodes).toBe(2);
    expect(await exists('auth_challenges', 'id', oldExpired)).toBe(false);
    expect(await exists('auth_challenges', 'id', oldUsed)).toBe(false);
    expect(await exists('auth_challenges', 'id', recent)).toBe(true);
    expect(await exists('auth_challenges', 'id', recentUsed)).toBe(true);
  });

  it('notifications: SENT and skipped older than 90 days go; FAILED, DEAD_LETTER, PENDING stay', async () => {
    const d = RETENTION.notificationsDays;
    const oldSent = await notification({ status: 'SENT', at: OUTSIDE(d), sentAt: OUTSIDE(d) });
    const oldSkipped = await notification({ status: 'SENT', at: OUTSIDE(d), lastError: 'SKIPPED: no booking' });
    const recentSent = await notification({ status: 'SENT', at: INSIDE(d), sentAt: INSIDE(d) });
    // Created long ago but only delivered recently (retries): kept until 90 days after delivery.
    const lateSent = await notification({ status: 'SENT', at: OUTSIDE(d), sentAt: INSIDE(d) });
    const failed = await notification({ status: 'FAILED', at: ago(400) });
    const dead = await notification({ status: 'DEAD_LETTER', at: ago(400) });
    const pending = await notification({ status: 'PENDING', at: ago(400) });
    const res = await runRetention(getDb(t.db), NOW);
    expect(res.deleted.notifications).toBe(2);
    expect(await exists('notifications', 'id', oldSent)).toBe(false);
    expect(await exists('notifications', 'id', oldSkipped)).toBe(false);
    for (const id of [recentSent, lateSent, failed, dead, pending]) {
      expect(await exists('notifications', 'id', id)).toBe(true);
    }
  });

  it('audit logs: older than 2 years go, whatever the severity', async () => {
    const d = RETENTION.auditLogsDays;
    const oldCritical = await audit(OUTSIDE(d), 'CRITICAL');
    const oldMedium = await audit(OUTSIDE(d), 'MEDIUM');
    const recent = await audit(INSIDE(d), 'MEDIUM');
    const res = await runRetention(getDb(t.db), NOW);
    expect(res.deleted.auditLogs).toBe(2);
    expect(await exists('audit_logs', 'id', oldCritical)).toBe(false);
    expect(await exists('audit_logs', 'id', oldMedium)).toBe(false);
    expect(await exists('audit_logs', 'id', recent)).toBe(true);
  });

  it('never touches users, bookings, slots or settings', async () => {
    const before = await Promise.all(['users', 'interview_slots', 'bookings', 'system_settings'].map((x) => count(x)));
    await runRetention(getDb(t.db), new Date(NOW.getTime() + 10 * 365 * DAY));
    const after = await Promise.all(['users', 'interview_slots', 'bookings', 'system_settings'].map((x) => count(x)));
    expect(after).toEqual(before);
  });

  it('deletes in bounded batches and stops at the batch cap', async () => {
    for (let i = 0; i < 7; i++) await audit(ago(800));
    const db = getDb(t.db);
    const first = await runRetention(db, NOW, { batchSize: 2, maxBatches: 3 });
    expect(first.deleted.auditLogs).toBe(6);
    expect(first.capped).toEqual(['auditLogs']);
    // 3 capped audit batches + one (empty) batch for each other table.
    expect(first.batches).toBe(6);
    const second = await runRetention(db, NOW, { batchSize: 2, maxBatches: 3 });
    expect(second.deleted.auditLogs).toBe(1);
    expect(second.capped).toEqual([]);
  });

  it('is idempotent: a second run deletes nothing', async () => {
    await session({ expiresAt: ago(40) });
    await audit(ago(800));
    const db = getDb(t.db);
    expect((await runRetention(db, NOW)).total).toBe(2);
    const again = await runRetention(db, NOW);
    expect(again.total).toBe(0);
    expect(again.batches).toBe(4);
  });
});

describe('daily window and claim', () => {
  it('runs only from 03:00 UTC, once per UTC day, even if runs overlap', async () => {
    const db = getDb(t.db);
    expect(await claimDailyRetention(db, new Date('2026-12-26T02:59:59.000Z'))).toBe(false);
    const [a, b] = await Promise.all([
      claimDailyRetention(db, new Date('2026-12-26T03:00:00.000Z')),
      claimDailyRetention(db, new Date('2026-12-26T03:00:00.000Z')),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(await claimDailyRetention(db, new Date('2026-12-26T03:05:00.000Z'))).toBe(false);
    expect(await claimDailyRetention(db, new Date('2026-12-26T23:55:00.000Z'))).toBe(false);
    // Missed 03:00 the next day (e.g. cron skipped): the next tick catches up.
    expect(await claimDailyRetention(db, new Date('2026-12-27T07:10:00.000Z'))).toBe(true);
    expect(await claimDailyRetention(db, new Date('2026-12-27T07:15:00.000Z'))).toBe(false);
  });

  it('the bookkeeping row never leaks into platform settings', async () => {
    const db = getDb(t.db);
    await claimDailyRetention(db, NOW);
    expect(await count('system_settings', `key = '${RETENTION_SETTING_KEY}'`)).toBe(1);
    expect(Object.keys(await loadSettings(db))).not.toContain(RETENTION_SETTING_KEY);
  });

  it('cron: cleans up only in the daily window, logs counts, audits only when something was deleted', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = { DB: t.db, RESEND_API_KEY: 'k' } as unknown as Env;
    const old = await session({ expiresAt: ago(40) });

    await runScheduled(env, { now: new Date('2026-12-26T02:55:00.000Z') });
    expect(await exists('sessions', 'token_hash', old)).toBe(true);

    await runScheduled(env, { now: NOW });
    expect(await exists('sessions', 'token_hash', old)).toBe(false);
    const line = log.mock.calls.map((c) => String(c[0])).find((s) => s.includes('"retention_cron"'));
    expect(JSON.parse(line!)).toMatchObject({ event: 'retention_cron', sessions: 1, total: 1, capped: [] });
    const entries = await t.db
      .prepare(`SELECT severity, actor_id, summary FROM audit_logs WHERE action = 'retention.cleanup'`)
      .all<{ severity: string; actor_id: string; summary: string }>();
    expect(entries.results).toHaveLength(1);
    expect(entries.results[0]).toMatchObject({ severity: 'MEDIUM', actor_id: 'system' });
    expect(entries.results[0]!.summary).toContain('1 sessions');

    // Same day again: not this run's turn; a forced run with nothing to delete adds no audit entry.
    await session({ expiresAt: ago(40) });
    await runScheduled(env, { now: new Date('2026-12-26T03:05:00.000Z') });
    expect(await count('sessions', `expires_at < '${ago(30)}'`)).toBe(1);
    await runDailyRetention(getDb(t.db), { now: NOW, force: true });
    expect(await count('sessions', `expires_at < '${ago(30)}'`)).toBe(0);
    await runScheduled(env, { now: NOW, cron: RETENTION_CRON });
    expect(await count('audit_logs', `action = 'retention.cleanup'`)).toBe(2);
    log.mockRestore();
  });
});
