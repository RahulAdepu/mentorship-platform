import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { rateLimit, authRateLimit } from './rate-limit';
import { csrfProtection } from './csrf';
import { onError } from './error-handler';

function limitedApp() {
  // Mirrors the stacking in index.ts: global limiter on '*', auth limiter on '/auth/*'.
  const app = new Hono();
  app.use('*', rateLimit());
  app.use('/auth/*', authRateLimit());
  app.get('/auth/session', (c) => c.json({ ok: true }));
  app.post('/auth/verify-otp', (c) => c.json({ ok: true }));
  return app;
}

// Every proxied request arrives from the same Vercel egress IP.
const VERCEL_EGRESS = '76.76.21.1';
function viaProxy(clientIp: string, init: RequestInit = {}): RequestInit {
  return {
    ...init,
    headers: { 'cf-connecting-ip': VERCEL_EGRESS, 'x-forwarded-for': `${clientIp}, ${VERCEL_EGRESS}` },
  };
}

describe('rate limiter behind the Vercel proxy', () => {
  it('gives each proxied client its own bucket', async () => {
    const app = limitedApp();
    for (let i = 1; i <= 15; i++) {
      const res = await app.request('/auth/verify-otp', viaProxy(`203.0.113.${i}`, { method: 'POST' }));
      expect(res.status, `client ${i}`).toBe(200);
    }
  });

  it('does not double-count /auth/* across the global and auth limiters', async () => {
    const app = limitedApp();
    for (let i = 0; i < 5; i++) {
      const res = await app.request('/auth/verify-otp', viaProxy('203.0.113.50', { method: 'POST' }));
      expect(res.status, `request ${i + 1}`).toBe(200);
    }
  });

  it('still limits a single client hammering a sign-in endpoint', async () => {
    const app = limitedApp();
    const statuses: number[] = [];
    for (let i = 0; i < 15; i++) {
      statuses.push((await app.request('/auth/verify-otp', viaProxy('203.0.113.60', { method: 'POST' }))).status);
    }
    expect(statuses).toContain(429);
  });

  it('never 429s normal page loads calling GET /auth/session', async () => {
    const app = limitedApp();
    for (let i = 0; i < 60; i++) {
      const res = await app.request('/auth/session', viaProxy('203.0.113.70'));
      expect(res.status, `load ${i + 1}`).toBe(200);
    }
  });
});

function csrfApp() {
  const app = new Hono<{ Bindings: { CORS_ORIGIN?: string; APP_ENV?: string } }>();
  app.use('*', csrfProtection() as never);
  app.post('/x', (c) => c.json({ ok: true }));
  return app;
}

describe('CSRF fails closed', () => {
  const post = { method: 'POST', headers: { Origin: 'https://evil.example' } };

  it('rejects cross-origin mutations when CORS_ORIGIN is unset in production', async () => {
    const res = await csrfApp().request('/x', post, { APP_ENV: 'production' });
    expect(res.status).toBe(403);
  });

  it('rejects cross-origin mutations when CORS_ORIGIN is * in production/staging', async () => {
    expect((await csrfApp().request('/x', post, { APP_ENV: 'production', CORS_ORIGIN: '*' })).status).toBe(403);
    expect((await csrfApp().request('/x', post, { APP_ENV: 'staging', CORS_ORIGIN: '*' })).status).toBe(403);
  });

  it('allows * only in test/development', async () => {
    expect((await csrfApp().request('/x', post, { APP_ENV: 'test', CORS_ORIGIN: '*' })).status).toBe(200);
    expect((await csrfApp().request('/x', post, { APP_ENV: 'development', CORS_ORIGIN: '*' })).status).toBe(200);
  });

  it('allows the configured origin and rejects others', async () => {
    const env = { APP_ENV: 'production', CORS_ORIGIN: 'https://mentorship-platform-gilt.vercel.app' };
    const ok = await csrfApp().request('/x', { method: 'POST', headers: { Origin: env.CORS_ORIGIN } }, env);
    expect(ok.status).toBe(200);
    expect((await csrfApp().request('/x', post, env)).status).toBe(403);
  });
});

describe('malformed request bodies', () => {
  function app() {
    const a = new Hono();
    a.onError(onError);
    a.post('/json', async (c) => c.json(await c.req.json()));
    a.post('/http400', () => {
      throw new HTTPException(400, { message: 'Malformed JSON in request body' });
    });
    return a;
  }

  it('maps a JSON SyntaxError to 400 VALIDATION_ERROR', async () => {
    const res = await app().request('/json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });

  it('maps a Hono HTTPException(400) to 400 VALIDATION_ERROR', async () => {
    const res = await app().request('/http400', { method: 'POST' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });
});
