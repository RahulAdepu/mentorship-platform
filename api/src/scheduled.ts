import type { Env } from './env';
import { getDb } from './db/drizzle';
import { processNotificationQueue } from './routes/notifications';

/**
 * Cron trigger handler (wrangler.toml: every 5 minutes). Delivers the
 * notification queue, which the admin UI promises happens automatically.
 */
export async function scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
  ctx.waitUntil(
    (async () => {
      try {
        await env.DB.exec('PRAGMA foreign_keys = ON');
        const result = await processNotificationQueue(getDb(env.DB), env);
        console.log(JSON.stringify({ event: 'notifications_cron', ...result }));
      } catch (err) {
        console.error(JSON.stringify({ event: 'notifications_cron_failed', error: (err as Error).message }));
      }
    })(),
  );
}
