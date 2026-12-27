/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from the wire */
/**
 * Database backups (docs/BACKUPS.md) against the real Worker, local D1 and wrangler's local R2
 * (run through api-e2e/run.ps1). Self-contained: signs in the founder (bootstrapping if needed).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { BASE, Client, expectError, localSql, okData, signIn, triggerCron } from './helpers';

const FOUNDER = 'founder@e2e.test';
let founder: Client;

beforeAll(async () => {
  // Earlier suites signed the founder in many times: age those codes past the 5-minute rate window.
  await localSql(
    `UPDATE auth_challenges SET created_at = '2000-01-01T00:00:00.000Z' WHERE email = '${FOUNDER}' AND consumed_at IS NOT NULL`,
  );
  founder = await signIn(FOUNDER);
  // Another suite (the RBAC matrix) may have started a backup: let it finish, then clear the
  // manual cooldown so this suite starts from a known state.
  await untilDone();
  await localSql(`DELETE FROM system_settings WHERE key = 'backupState'`);
});

async function untilDone(): Promise<any> {
  for (let i = 0; i < 60; i++) {
    const list = okData(await founder.get('/api/ops/backups'));
    if (list.current?.status !== 'RUNNING') return list;
    await triggerCron(); // the 5-minute cron continues a large backup one step at a time
  }
  throw new Error('backup did not finish');
}

describe('Database backups', () => {
  it('POST runs a backup into local R2; GET lists it with row counts; a second POST is rate-limited', async () => {
    const before = okData(await founder.get('/api/ops/backups'));
    expect(before).toMatchObject({ configured: true, environment: 'development', retentionCount: 12 });

    const started = okData(await founder.post('/api/ops/backups'), 201);
    expect(started.id).toMatch(/^\d{4}-\d{2}-\d{2}T\d{4}(\d{2})?Z$/);
    const list = await untilDone();
    expect(list.current).toMatchObject({ id: started.id, status: 'DONE', trigger: 'manual' });
    const backup = list.backups.find((b: any) => b.id === started.id);
    expect(backup).toMatchObject({ status: 'COMPLETE', trigger: 'manual', encrypted: false });
    expect(backup.sizeBytes).toBeGreaterThan(0);
    const users = backup.tables.find((t: any) => t.name === 'users');
    const [[n]] = (await localSql('SELECT COUNT(*) FROM users')) as [[number]];
    expect(users.rows).toBe(n);
    expect(backup.schemaVersion).toMatch(/^\d{4}_.*\.sql$/);

    expectError(await founder.post('/api/ops/backups'), 429, 'RATE_LIMITED');
    const audit = okData(await founder.get('/api/users/audit?action=ops.'));
    expect(audit.some((e: any) => e.action === 'ops.backupManual' && e.severity === 'CRITICAL')).toBe(true);
    expect(audit.some((e: any) => e.action === 'ops.backup' && e.severity === 'MEDIUM')).toBe(true);
  });

  it('the weekly cron trigger starts one too (same minute gets its own folder)', async () => {
    const res = await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent('0 4 * * 0')}`);
    expect(res.ok).toBe(true);
    // The cron handler works in waitUntil: wait for the scheduled run to appear, then to finish.
    await expect
      .poll(async () => okData(await founder.get('/api/ops/backups')).current?.trigger, { timeout: 15_000 })
      .toBe('scheduled');
    const list = await untilDone();
    expect(list.current).toMatchObject({ status: 'DONE', trigger: 'scheduled' });
    expect(list.backups.filter((b: any) => b.status === 'COMPLETE').length).toBeGreaterThanOrEqual(2);
    expect(new Set(list.backups.map((b: any) => b.id)).size).toBe(list.backups.length);
  });

  it('non-founders cannot start a backup', async () => {
    const anon = new Client('anon');
    expectError(await anon.post('/api/ops/backups'), 401);
  });
});
