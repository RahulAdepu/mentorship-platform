/**
 * Daily data retention (docs/RUNBOOK.md "Audit log and data retention"). Deletes rows that have
 * served their purpose, in small batches, so the job stays far inside the D1 free tier and the
 * Worker CPU limit. It never touches users, bookings, evaluations, profiles or slots.
 *
 * Runs from the 5-minute cron (scheduled.ts) once per UTC day: the first run at or after
 * RETENTION_HOUR_UTC claims the day in system_settings ('retentionLastRunAt') with one conditional
 * upsert, so overlapping runs cannot both clean up, and a missed 03:00 run is caught up by the next
 * one. Every DELETE is idempotent, so a run that dies halfway is simply finished the next day.
 */
import { sql } from 'drizzle-orm';
import type { DrizzleDb } from '../db/drizzle';
import { appendAudit } from '../db/audit';
import { runAccessRequestRetention, type AccessRetentionResult } from './access-requests';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Retention periods. Change them here (and in docs/RUNBOOK.md). */
export const RETENTION = {
  /** Sessions that expired, or were revoked, this long ago. */
  sessionsDays: 30,
  /** Sign-in codes (auth_challenges) that expired or were used this long ago. */
  otpCodesDays: 7,
  /** Delivered or skipped emails (status SENT) this old. FAILED, DEAD_LETTER and PENDING are kept. */
  notificationsDays: 90,
  /** Audit entries of every severity this old (2 years). */
  auditLogsDays: 730,
} as const;

/** Rows per DELETE, and at most this many DELETEs per table per run (so <= 5,000 rows a table a day). */
export const RETENTION_BATCH_SIZE = 500;
export const RETENTION_MAX_BATCHES = 10;
/** The daily run happens on the first cron tick at or after this UTC hour (03:00 UTC = 08:30 IST). */
export const RETENTION_HOUR_UTC = 3;
/** system_settings key holding the ISO time of the last claimed run. */
export const RETENTION_SETTING_KEY = 'retentionLastRunAt';

export type RetentionTable = 'sessions' | 'otpCodes' | 'notifications' | 'auditLogs';

export interface RetentionResult {
  deleted: Record<RetentionTable, number>;
  total: number;
  batches: number;
  /** Tables that hit RETENTION_MAX_BATCHES; the rest waits for tomorrow. */
  capped: RetentionTable[];
}

interface TableRule {
  key: RetentionTable;
  table: string;
  days: number;
  /** WHERE clause for "old enough to delete"; ? is the cutoff ISO time (bound for each ?). */
  where: string;
}

// Each rule reads only what it deletes: the subquery stops at LIMIT rows. notifications and
// audit_logs are range scans on idx_notifications_created / idx_audit_timestamp; sessions and
// auth_challenges are small (rows live days, then go here).
const RULES: TableRule[] = [
  {
    key: 'sessions',
    table: 'sessions',
    days: RETENTION.sessionsDays,
    where: 'expires_at < ?1 OR (revoked_at IS NOT NULL AND revoked_at < ?1)',
  },
  {
    key: 'otpCodes',
    table: 'auth_challenges',
    days: RETENTION.otpCodesDays,
    where: 'expires_at < ?1 OR (consumed_at IS NOT NULL AND consumed_at < ?1)',
  },
  {
    key: 'notifications',
    table: 'notifications',
    days: RETENTION.notificationsDays,
    // SENT covers delivered rows and skipped ones (last_error 'SKIPPED: ...', sent_at NULL).
    where: "created_at < ?1 AND status = 'SENT' AND COALESCE(sent_at, updated_at) < ?1",
  },
  {
    key: 'auditLogs',
    table: 'audit_logs',
    days: RETENTION.auditLogsDays,
    where: 'timestamp_utc < ?1',
  },
];

export function retentionCutoffs(now: Date): Record<RetentionTable, string> {
  const out = {} as Record<RetentionTable, string>;
  for (const r of RULES) out[r.key] = new Date(now.getTime() - r.days * DAY_MS).toISOString();
  return out;
}

/**
 * Claims today's run: true for exactly one caller per UTC day, and only from RETENTION_HOUR_UTC on.
 * One statement (upsert with a WHERE on the stored day), so two overlapping cron runs cannot both win.
 */
export async function claimDailyRetention(db: DrizzleDb, now: Date): Promise<boolean> {
  if (now.getUTCHours() < RETENTION_HOUR_UTC) return false;
  const iso = now.toISOString();
  const res = await db.run(sql`
    INSERT INTO system_settings (key, value, updated_by, updated_at)
    VALUES (${RETENTION_SETTING_KEY}, ${iso}, 'system', ${iso})
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    WHERE substr(system_settings.value, 1, 10) < substr(excluded.value, 1, 10)`);
  return (res.meta?.changes ?? 0) > 0;
}

/** Deletes old rows in bounded batches. Safe to run any number of times. */
export async function runRetention(
  db: DrizzleDb,
  now = new Date(),
  limits: { batchSize?: number; maxBatches?: number } = {},
): Promise<RetentionResult> {
  const batchSize = limits.batchSize ?? RETENTION_BATCH_SIZE;
  const maxBatches = limits.maxBatches ?? RETENTION_MAX_BATCHES;
  const cutoffs = retentionCutoffs(now);
  const deleted: Record<RetentionTable, number> = { sessions: 0, otpCodes: 0, notifications: 0, auditLogs: 0 };
  const capped: RetentionTable[] = [];
  let batches = 0;

  for (const rule of RULES) {
    const stmt = db.$client.prepare(
      `DELETE FROM ${rule.table} WHERE rowid IN (SELECT rowid FROM ${rule.table} WHERE ${rule.where} LIMIT ?2)`,
    );
    for (let i = 0; ; i++) {
      if (i >= maxBatches) {
        capped.push(rule.key);
        break;
      }
      const res = await stmt.bind(cutoffs[rule.key], batchSize).run();
      batches++;
      const n = res.meta?.changes ?? 0;
      deleted[rule.key] += n;
      if (n < batchSize) break;
    }
  }

  const total = Object.values(deleted).reduce((a, b) => a + b, 0);
  return { deleted, total, batches, capped };
}

function describe(result: RetentionResult): string {
  const d = result.deleted;
  const parts = [
    `${d.sessions} sessions`,
    `${d.otpCodes} sign-in codes`,
    `${d.notifications} sent emails`,
    `${d.auditLogs} audit entries`,
  ];
  return `Removed ${result.total} old rows: ${parts.join(', ')}${result.capped.length ? ' (more left for tomorrow)' : ''}`;
}

/**
 * The cron entry point: claims the day (unless forced), cleans up, logs one structured line and,
 * only when something was deleted, records one MEDIUM 'retention.cleanup' audit entry.
 * Returns null when it was not this run's turn.
 */
export async function runDailyRetention(
  db: DrizzleDb,
  opts: { now?: Date; force?: boolean } = {},
): Promise<RetentionResult | null> {
  const now = opts.now ?? new Date();
  if (!opts.force && !(await claimDailyRetention(db, now))) return null;
  const started = Date.now();
  const result = await runRetention(db, now);
  // Access requests (docs/ACCESS_REQUESTS.md): expire old PENDING, delete old decisions and counters.
  let access: AccessRetentionResult = { expired: 0, deletedRequests: 0, deletedAttempts: 0 };
  try {
    access = await runAccessRequestRetention(db, now);
  } catch (err) {
    console.error(JSON.stringify({ event: 'access_request_retention_failed', error: (err as Error).message }));
  }
  console.log(
    JSON.stringify({
      event: 'retention_cron',
      ...result.deleted,
      accessRequests: access,
      total: result.total,
      batches: result.batches,
      capped: result.capped,
      ms: Date.now() - started,
    }),
  );
  const accessChanged = access.expired + access.deletedRequests;
  if (result.total > 0 || accessChanged > 0) {
    const accessText = accessChanged
      ? `; access requests: ${access.expired} expired, ${access.deletedRequests} old ones removed`
      : '';
    await appendAudit(db, null, 'retention.cleanup', 'system', 'retention', describe(result) + accessText, {
      deleted: result.deleted,
      accessRequests: access,
      capped: result.capped,
      periodsDays: { ...RETENTION },
    });
  }
  return result;
}
