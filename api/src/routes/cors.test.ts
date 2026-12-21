import { describe, it, expect } from 'vitest';
import worker from '../index';

// Exercises the real Worker entry's CORS policy via preflight requests (answered before any
// route, auth or DB work beyond the PRAGMA, which the stub DB accepts).
const DB = { exec: async () => ({ count: 0, duration: 0 }) } as unknown as D1Database;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

async function preflight(origin: string, env: { APP_ENV: string; CORS_ORIGIN?: string }) {
  const req = new Request('http://api.test/api/settings', {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'PATCH' },
  });
  return worker.fetch(req as Request<unknown, IncomingRequestCfProperties>, { DB, ...env } as never, ctx);
}

const APP = 'https://mentorship-platform-gilt.vercel.app';

describe('CORS policy (api/src/index.ts)', () => {
  it('echoes an exactly matching configured origin, with credentials', async () => {
    const res = await preflight(APP, { APP_ENV: 'production', CORS_ORIGIN: `https://other.example, ${APP}` });
    expect(res.headers.get('access-control-allow-origin')).toBe(APP);
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('sends no allow-origin for an origin that is not configured', async () => {
    const res = await preflight('https://evil.example', { APP_ENV: 'production', CORS_ORIGIN: APP });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('does not treat a prefix/suffix of the configured origin as a match', async () => {
    const res = await preflight(`${APP}.evil.example`, { APP_ENV: 'production', CORS_ORIGIN: APP });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it.each([['production'], ['staging']])('fails closed in %s when CORS_ORIGIN is unset or *', async (APP_ENV) => {
    for (const CORS_ORIGIN of [undefined, '', '*']) {
      const res = await preflight('https://evil.example', { APP_ENV, CORS_ORIGIN });
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
      expect(res.headers.get('access-control-allow-credentials')).toBeNull();
    }
  });

  it.each([['test'], ['development']])(
    'allows * without credentials in %s when CORS_ORIGIN is unset or *',
    async (APP_ENV) => {
      for (const CORS_ORIGIN of [undefined, '*']) {
        const res = await preflight('http://localhost:5173', { APP_ENV, CORS_ORIGIN });
        expect(res.headers.get('access-control-allow-origin')).toBe('*');
        expect(res.headers.get('access-control-allow-credentials')).toBeNull();
      }
    },
  );
});
