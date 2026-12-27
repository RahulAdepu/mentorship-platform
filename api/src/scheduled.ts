import type { Env } from './env';
import { getDb } from './db/drizzle';
import { instrumentD1, isDbStatsEnabled } from './lib/db-stats';
import { processNotificationQueue } from './routes/notifications';
import { enqueueDueReminders } from './services/reminders';
import { runDailyRetention } from './services/retention';
import { BACKUP_CRON, runScheduledBackup } from './services/backup';

/**
 * Cron string that forces the retention cleanup now. Only reachable through wrangler dev's
 * /__scheduled?cron=... (local tests); deployed triggers are just the 5-minute one.
 */
export const RETENTION_CRON = '0 3 * * *';

/**
 * Cron trigger handler (wrangler.toml: every 5 minutes). Queues interview reminders, then delivers
 * the notification queue (which the admin UI promises happens automatically), so a reminder goes
 * out in the same run that queued it. Once a day it also deletes expired data (services/retention.ts),
 * and once a week it backs the database up to R2, one bounded step per tick (services/backup.ts).
 */
export async function scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
  ctx.waitUntil(runScheduled(env, { cron: controller.cron }));
}

export async function runScheduled(env: Env, opts: { cron?: string; now?: Date } = {}): Promise<void> {
  // Local measurement only (docs/PERFORMANCE.md): count this run's D1 work and log it.
  const instrumented = isDbStatsEnabled(env) ? instrumentD1(env.DB) : null;
  const d1 = instrumented?.db ?? env.DB;
  const startedAt = Date.now();
  const db = getDb(d1);
  try {
    const reminders = await enqueueDueReminders(db);
    console.log(JSON.stringify({ event: 'reminders_cron', ...reminders }));
  } catch (err) {
    // Never let a reminder failure stop delivery of everything else.
    console.error(JSON.stringify({ event: 'reminders_cron_failed', error: (err as Error).message }));
  }
  try {
    const result = await processNotificationQueue(db, env);
    console.log(JSON.stringify({ event: 'notifications_cron', ...result }));
  } catch (err) {
    console.error(JSON.stringify({ event: 'notifications_cron_failed', error: (err as Error).message }));
  }
  try {
    // Last, so cleanup never delays delivery. Logs its own 'retention_cron' line when it runs.
    await runDailyRetention(db, { now: opts.now, force: opts.cron === RETENTION_CRON });
  } catch (err) {
    console.error(JSON.stringify({ event: 'retention_cron_failed', error: (err as Error).message }));
  }
  try {
    // Weekly backup (docs/BACKUPS.md): Sunday from 04:00 UTC starts it; each tick continues it.
    await runScheduledBackup(env, d1, { now: opts.now, force: opts.cron === BACKUP_CRON });
  } catch (err) {
    console.error(JSON.stringify({ event: 'backup_cron_failed', error: (err as Error).message }));
  }
  if (instrumented) {
    console.log(JSON.stringify({ event: 'db_stats', ms: Date.now() - startedAt, ...instrumented.stats }));
  }
}
