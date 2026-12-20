import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import type { Env } from '../env';
import { ok } from '../lib/response';
import { getDb } from '../db/drizzle';

type HonoEnv = { Bindings: Env; Variables: { requestId: string } };

export function healthRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/', async (c) => {
    const db = getDb(c.env.DB);
    const check = await db.get<{ ok: number }>(sql`SELECT 1 as ok`);
    return ok(c, {
      status: check?.ok === 1 ? 'ok' : 'degraded',
      mode: 'd1',
      environment: c.env.APP_ENV ?? 'production',
      timestampUtc: new Date().toISOString(),
    });
  });

  return app;
}
