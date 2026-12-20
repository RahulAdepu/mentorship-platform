import type { MiddlewareHandler } from 'hono';
import type { Env } from '../env';

type HonoEnv = { Bindings: Env; Variables: Record<string, unknown> };

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function csrfProtection(): MiddlewareHandler<HonoEnv> {
  return async (c, next) => {
    if (!MUTATION_METHODS.has(c.req.method)) {
      return next();
    }

    const origin = c.req.header('origin');
    if (!origin) {
      return c.json(
        { ok: false, error: { code: 'CSRF_REJECTED', message: 'Origin header required for mutations' } },
        403,
      );
    }

    const allowed = c.env.CORS_ORIGIN;
    if (allowed && allowed !== '*') {
      const origins = allowed.split(',').map((s: string) => s.trim());
      if (!origins.includes(origin)) {
        return c.json(
          { ok: false, error: { code: 'CSRF_REJECTED', message: 'Origin not allowed' } },
          403,
        );
      }
    }

    await next();
  };
}
