import { Hono } from 'hono';
import type { Env } from '../env';
import { ok } from '../lib/response';

type HonoEnv = { Bindings: Env; Variables: { requestId: string } };

export function healthRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/', async (c) => {
    const check = await c.env.DB.prepare('SELECT 1 as ok').first<{ ok: number }>();
    return ok(c, {
      status: check?.ok === 1 ? 'ok' : 'degraded',
      mode: 'd1',
      environment: c.env.APP_ENV ?? 'production',
      timestampUtc: new Date().toISOString(),
    });
  });

  return app;
}
