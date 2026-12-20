import type { Context, MiddlewareHandler } from 'hono';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const CLEANUP_INTERVAL = 60_000;

interface RateLimitOptions {
  windowMs?: number;
  max?: number;
  /** Requests for which this limiter does not count or block. */
  skip?: (c: Context) => boolean;
}

/**
 * Best-effort client identifier.
 *
 * Browser traffic reaches the Worker through Vercel rewrites, so
 * `cf-connecting-ip` is a Vercel egress IP shared by every user. Vercel puts
 * the real client IP first in `x-forwarded-for` (Cloudflare appends the hop
 * after it), so the first XFF entry is preferred.
 *
 * NOTE: XFF is client-controlled for requests that hit the workers.dev URL
 * directly, so an attacker can rotate it to dodge this limiter. That is
 * acceptable: this limiter only smooths abuse. Real brute-force protection
 * lives in routes/auth.ts (per-email OTP request cap, per-challenge attempt
 * cap enforced atomically in the database).
 */
export function clientKey(c: Context): string {
  const xff = c.req.header('x-forwarded-for');
  const first = xff?.split(',')[0]?.trim();
  if (first) return first;
  return c.req.header('cf-connecting-ip') || 'unknown';
}

export function rateLimit(opts: RateLimitOptions = {}): MiddlewareHandler {
  const windowMs = opts.windowMs ?? 60_000;
  // Per client, per path, per window. Generous enough that a shared office
  // NAT (~30 people) refreshing pages cannot lock anyone out.
  const max = opts.max ?? 120;
  // Each limiter owns its store, so stacked limiters (global + auth) never
  // double-count the same request in a shared bucket.
  const store = new Map<string, RateLimitEntry>();
  let lastCleanup = Date.now();

  function cleanup(now: number) {
    if (now - lastCleanup < CLEANUP_INTERVAL) return;
    lastCleanup = now;
    for (const [key, entry] of store) {
      if (entry.resetAt <= now) store.delete(key);
    }
  }

  return async (c, next) => {
    if (opts.skip?.(c)) return next();

    const now = Date.now();
    cleanup(now);
    const key = `${clientKey(c)}:${c.req.path}`;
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

/**
 * Stricter limit for sign-in endpoints. `GET /auth/session` is exempt: every
 * page load calls it, and it only reads an existing session (the global
 * limiter still covers it).
 */
export function authRateLimit(): MiddlewareHandler {
  return rateLimit({
    windowMs: 60_000,
    max: 10,
    skip: (c) => c.req.method === 'GET' && c.req.path === '/auth/session',
  });
}

export function writeRateLimit(): MiddlewareHandler {
  return rateLimit({ windowMs: 60_000, max: 20 });
}

export function readRateLimit(): MiddlewareHandler {
  return rateLimit({ windowMs: 60_000, max: 60 });
}
