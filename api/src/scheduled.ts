import type { Env } from './env';
import { getDb } from './db/drizzle';
import { instrumentD1, isDbStatsEnabled } from './lib/db-stats';
import { processNotificationQueue } from './routes/notifications';
import { enqueueDueReminders } from './services/reminders';

/**
 * Cron trigger handler (wrangler.toml: every 5 minutes). Queues interview reminders, then delivers
 * the notification queue (which the admin UI promises happens automatically), so a reminder goes
 * out in the same run that queued it.
 */
export async function scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
  ctx.waitUntil(runScheduled(env));
}

export async function runScheduled(env: Env): Promise<void> {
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
  if (instrumented) {
    console.log(JSON.stringify({ event: 'db_stats', ms: Date.now() - startedAt, ...instrumented.stats }));
  }
}
