/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from the wire */
/**
 * Audit severity filters and the daily retention cleanup against the real Worker and local D1
 * (run through api-e2e/run.ps1). Self-contained: signs in the founder (bootstrapping if needed).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { BASE, Client, expectError, localSql, okData, signIn } from './helpers';

const FOUNDER = 'founder@e2e.test';
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

let founder: Client;

beforeAll(async () => {
  // Earlier suites signed the founder in many times: age those codes past the 5-minute rate window.
  await localSql(
    `UPDATE auth_challenges SET created_at = '2000-01-01T00:00:00.000Z' WHERE email = '${FOUNDER}' AND consumed_at IS NOT NULL`,
  );
  founder = await signIn(FOUNDER);
});

describe('Audit log severity filter', () => {
  it('stamps sign-ins MEDIUM and filters by one or several levels', async () => {
    const medium = okData(await founder.get('/api/users/audit?severity=MEDIUM'));
    expect(medium.length).toBeGreaterThan(0);
    expect(medium.every((e: any) => e.severity === 'MEDIUM')).toBe(true);
    expect(medium.some((e: any) => e.action === 'auth.login' && e.actorId === founder.user.id)).toBe(true);

    const important = okData(await founder.get('/api/users/audit?severity=CRITICAL,HIGH&limit=50'));
    expect(important.every((e: any) => e.severity !== 'MEDIUM')).toBe(true);

    const mine = okData(await founder.get(`/api/users/audit?actorId=${founder.user.id}&action=auth.`));
    expect(mine.every((e: any) => e.actorId === founder.user.id && e.action.startsWith('auth.'))).toBe(true);

    expectError(await founder.get('/api/users/audit?severity=LOW'), 400, 'VALIDATION_ERROR');
    expectError(await founder.get('/api/users/audit?from=2026-12-31&to=2026-01-01'), 400, 'VALIDATION_ERROR');
  });
});

describe('Daily retention cleanup', () => {
  it('deletes only rows past their retention period, then records one MEDIUM audit entry', async () => {
    const uid = founder.user.id;
    const tag = `ret${Date.now()}`;
    const seed = [
      `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES
        ('${tag}_old_sess', '${uid}', '${ago(31)}'), ('${tag}_new_sess', '${uid}', '${ago(29)}')`,
      `INSERT INTO auth_challenges (id, email, code_hash, expires_at, created_at) VALUES
        ('${tag}_old_otp', 'x@e2e.test', 'h', '${ago(8)}', '${ago(8)}'),
        ('${tag}_new_otp', 'x@e2e.test', 'h', '${ago(6)}', '${ago(6)}')`,
      `INSERT INTO notifications (id, event_key, channel, recipient_email, template, status, last_error, sent_at, created_at, updated_at) VALUES
        ('${tag}_old_sent', '${tag}_e1', 'EMAIL', 'x@e2e.test', 't', 'SENT', '', '${ago(91)}', '${ago(91)}', '${ago(91)}'),
        ('${tag}_old_skip', '${tag}_e2', 'EMAIL', 'x@e2e.test', 't', 'SENT', 'SKIPPED: gone', NULL, '${ago(91)}', '${ago(91)}'),
        ('${tag}_old_dead', '${tag}_e3', 'EMAIL', 'x@e2e.test', 't', 'DEAD_LETTER', 'x', NULL, '${ago(400)}', '${ago(400)}')`,
      `INSERT INTO audit_logs (id, timestamp_utc, actor_id, actor_role, action, entity_type, entity_id, severity) VALUES
        ('${tag}_old_aud', '${ago(731)}', 'system', 'SYSTEM', 'users.updateRole', 'user', 'x', 'CRITICAL'),
        ('${tag}_new_aud', '${ago(729)}', 'system', 'SYSTEM', 'users.updateRole', 'user', 'x', 'CRITICAL')`,
    ];
    for (const stmt of seed) await localSql(stmt);

    // RETENTION_CRON forces the run (the 5-minute cron runs it once a day from 03:00 UTC).
    const res = await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent('0 3 * * *')}`);
    expect(res.ok).toBe(true);

    const left = async () =>
      (
        await localSql(`
          SELECT token_hash AS id FROM sessions WHERE token_hash LIKE '${tag}%'
          UNION ALL SELECT id FROM auth_challenges WHERE id LIKE '${tag}%'
          UNION ALL SELECT id FROM notifications WHERE id LIKE '${tag}%'
          UNION ALL SELECT id FROM audit_logs WHERE id LIKE '${tag}%'`)
      )
        .map((r) => String(r[0]))
        .sort();
    await expect
      .poll(left, { timeout: 15_000 })
      .toEqual([`${tag}_new_aud`, `${tag}_new_otp`, `${tag}_new_sess`, `${tag}_old_dead`].sort());

    const cleanup = okData(await founder.get('/api/users/audit?action=retention.cleanup'));
    expect(cleanup[0]).toMatchObject({ severity: 'MEDIUM', actorId: 'system', entityType: 'system' });
    // Other suites' rows may be removed in the same run, so only the shape of the summary is fixed.
    expect(cleanup[0].summary).toMatch(
      /^Removed \d+ old rows: \d+ sessions, \d+ sign-in codes, \d+ sent emails, \d+ audit entries/,
    );
  });
});
