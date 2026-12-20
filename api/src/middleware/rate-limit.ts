import type { MiddlewareHandler } from 'hono';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const store = new Map<string, RateLimitEntry>();

const CLEANUP_INTERVAL = 60_000;
let lastCleanup = Date.now();

function cleanup() {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL) return;
  lastCleanup = now;
  for (const [key, entry] of store) {
    if (entry.resetAt <= now) store.delete(key);
  }
}

interface RateLimitOptions {
  windowMs?: number;
  max?: number;
}

export function rateLimit(opts: RateLimitOptions = {}): MiddlewareHandler {
  const windowMs = opts.windowMs ?? 60_000;
  const max = opts.max ?? 30;

  return async (c, next) => {
    cleanup();
    const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || 'unknown';
    const key = `${ip}:${c.req.path}`;
    const now = Date.now();
    let entry = store.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      store.set(key, entry);
    }

    entry.count++;

    c.header('X-RateLimit-Limit', String(max));
    c.header('X-RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    c.header('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      return c.json(
        { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many requests' } },
        429,
      );
    }

    await next();
  };
}

export function authRateLimit(): MiddlewareHandler {
  return rateLimit({ windowMs: 60_000, max: 5 });
}

export function writeRateLimit(): MiddlewareHandler {
  return rateLimit({ windowMs: 60_000, max: 20 });
}

export function readRateLimit(): MiddlewareHandler {
  return rateLimit({ windowMs: 60_000, max: 60 });
}
