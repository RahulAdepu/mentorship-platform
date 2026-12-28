import { describe, expect, it } from 'vitest';
import initSqlJs from 'sql.js';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  AUDIT_ACTION_SEVERITY,
  AUDIT_SEVERITIES,
  auditActionsWithSeverity,
  auditSeverityOf,
} from '../../../shared/audit-severity';
import { createTestDb } from '../test-helpers';
import { getDb } from './drizzle';
import { appendAudit, auditStatement } from './audit';

/** Actions introduced after migration 0010: no audit rows existed for them, so nothing to backfill. */
const ADDED_AFTER_0010 = new Set([
  'request.approved',
  'request.denied',
  'request.submitted',
  'users.merge',
  'users.clearUsername',
  'ops.backup',
  'ops.backupManual',
]);

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MIGRATIONS = join(ROOT, 'migrations');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

/** Every string literal passed as the action argument of an audit writer, with its file. */
function auditActionsInCode(): Array<{ file: string; action: string }> {
  const writers = /(?:appendAudit|auditStatement)\(\s*[\w.]+,\s*[^,]+,\s*([^,]+),|recordAudit\(\s*[^,]+,\s*([^,]+),/g;
  const found: Array<{ file: string; action: string }> = [];
  for (const file of [...sourceFiles(join(ROOT, 'api/src')), ...sourceFiles(join(ROOT, 'src/services'))]) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(writers)) {
      const arg = (m[1] ?? m[2] ?? '').trim();
      for (const lit of arg.matchAll(/'([^']+)'/g)) found.push({ file, action: lit[1]! });
    }
  }
  return found;
}

describe('audit severity mapping', () => {
  it('maps every action the code writes explicitly (no silent HIGH default)', () => {
    const used = auditActionsInCode();
    expect(used.length).toBeGreaterThan(30);
    const missing = used.filter((u) => !Object.prototype.hasOwnProperty.call(AUDIT_ACTION_SEVERITY, u.action));
    expect(missing).toEqual([]);
  });

  it('follows the agreed levels', () => {
    expect(auditSeverityOf('users.updateRole')).toBe('CRITICAL');
    expect(auditSeverityOf('users.updateStatus')).toBe('CRITICAL');
    expect(auditSeverityOf('settings.update')).toBe('CRITICAL');
    expect(auditSeverityOf('reports.export')).toBe('CRITICAL');
    expect(auditSeverityOf('bookings.create')).toBe('HIGH');
    expect(auditSeverityOf('evaluations.publish')).toBe('HIGH');
    expect(auditSeverityOf('users.invite')).toBe('HIGH');
    expect(auditSeverityOf('auth.login')).toBe('MEDIUM');
    expect(auditSeverityOf('retention.cleanup')).toBe('MEDIUM');
    expect(auditSeverityOf('something.new')).toBe('HIGH');
    expect(auditSeverityOf('toString')).toBe('HIGH');
  });

  it('migration 0010 backfills with exactly the same lists (actions added later have no old rows)', () => {
    const mapped = (sev: 'CRITICAL' | 'MEDIUM') =>
      auditActionsWithSeverity(sev).filter((a) => !ADDED_AFTER_0010.has(a));
    const sqlText = readFileSync(join(MIGRATIONS, '0010_audit_severity.sql'), 'utf8');
    const listFor = (sev: string) => {
      const m = new RegExp(`SET severity = '${sev}' WHERE action IN \\(([^)]*)\\)`).exec(sqlText);
      return [...(m?.[1] ?? '').matchAll(/'([^']+)'/g)].map((x) => x[1]).sort();
    };
    expect(listFor('CRITICAL')).toEqual(mapped('CRITICAL'));
    expect(listFor('MEDIUM')).toEqual(mapped('MEDIUM'));
  });
});

describe('migration 0010 on a populated database', () => {
  it('adds severity, backfills existing rows by action and enforces the CHECK', async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    const files = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const before = files.filter((f) => f < '0010');
    for (const f of before) db.run(readFileSync(join(MIGRATIONS, f), 'utf8'));

    const actions = [
      ...Object.keys(AUDIT_ACTION_SEVERITY).filter((a) => !ADDED_AFTER_0010.has(a)),
      'legacy.unknownAction',
    ];
    actions.forEach((action, i) =>
      db.run(
        `INSERT INTO audit_logs (id, timestamp_utc, actor_id, actor_role, action, entity_type, entity_id, summary)
         VALUES (?, ?, 'usr_x', 'FOUNDER', ?, 'user', 'usr_x', 'old row')`,
        [`aud_${i}`, `2025-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`, action],
      ),
    );

    for (const f of files.filter((f) => f >= '0010')) db.run(readFileSync(join(MIGRATIONS, f), 'utf8'));

    const rows = db.exec('SELECT action, severity FROM audit_logs')[0]!.values as [string, string][];
    expect(rows).toHaveLength(actions.length);
    for (const [action, severity] of rows) expect(severity).toBe(auditSeverityOf(action));

    expect(() =>
      db.run(
        `INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, severity)
         VALUES ('aud_bad', 's', 'SYSTEM', 'x', 'y', 'z', 'LOW')`,
      ),
    ).toThrow(/CHECK/);

    const indexes = db
      .exec("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'audit_logs'")[0]!
      .values.flat();
    expect(indexes).toEqual(expect.arrayContaining(['idx_audit_severity', 'idx_audit_actor']));
    db.close();
  });
});

describe('appendAudit', () => {
  it('stamps severity from the action, without call-site changes', async () => {
    const t = await createTestDb();
    const db = getDb(t.db);
    await appendAudit(db, null, 'users.updateRole', 'user', 'u1', 'role');
    await appendAudit(db, null, 'auth.login', 'user', 'u1', 'login');
    await auditStatement(db, null, 'bookings.create', 'bookings', 'b1', 'booked').run();
    const rows = await t.db
      .prepare('SELECT action, severity FROM audit_logs ORDER BY action')
      .all<{ action: string; severity: string }>();
    expect(rows.results).toEqual([
      { action: 'auth.login', severity: 'MEDIUM' },
      { action: 'bookings.create', severity: 'HIGH' },
      { action: 'users.updateRole', severity: 'CRITICAL' },
    ]);
    expect(AUDIT_SEVERITIES).toEqual(['CRITICAL', 'HIGH', 'MEDIUM']);
    t.close();
  });
});
