import type { Env } from './env';
import { getDb } from './db/drizzle';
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
  try {
    await env.DB.exec('PRAGMA foreign_keys = ON');
  } catch {
    /* best effort */
  }
  const db = getDb(env.DB);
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
}
