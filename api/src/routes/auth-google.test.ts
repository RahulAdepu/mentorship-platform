import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestApp, createTestDb, seedTestData, TEST_IDS } from '../test-helpers';
import { authRateLimit } from '../middleware/rate-limit';
import { openProof } from '../services/access-requests';
import {
  isGoogleEnabled,
  openFlow,
  pkceChallenge,
  safeReturnPath,
  sealFlow,
  validateIdToken,
} from '../services/oauth-google';

const APP = 'https://app.example.com';
const ENV = { APP_URL: APP } as never;
const CLIENT_ID = 'test-client-id';
const SECRET = 'test-session-secret-at-least-32-chars';

/** UTF-8 base64url, as in a real JWT. */
function b64url(s: string) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
function idToken(claims: Record<string, unknown>) {
  return `${b64url('{"alg":"RS256","kid":"k"}')}.${b64url(JSON.stringify(claims))}.sig`;
}

/** What the mocked Google token endpoint returns; `nonce` is filled in from the started flow. */
let claims: Record<string, unknown> = {};
let tokenStatus = 200;
let tokenCalls: URLSearchParams[] = [];

vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      tokenCalls.push(new URLSearchParams(String(init?.body)));
      if (tokenStatus !== 200) return new Response('{"error":"invalid_grant"}', { status: tokenStatus });
      return new Response(JSON.stringify({ id_token: idToken(claims), access_token: 'x' }), { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  }),
);

function baseClaims(email: string, nonce: string, extra: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: '1234567890',
    email,
    email_verified: true,
    name: 'From Google',
    nonce,
    iat: now,
    exp: now + 3600,
    ...extra,
  };
}

describe('Google sign-in', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    const now = new Date().toISOString();
    for (const [id, email, status] of [
      ['usr_invited0001', 'invited@test.com', 'INVITED'],
      ['usr_suspend0001', 'suspended@test.com', 'SUSPENDED'],
    ]) {
      await db.db
        .prepare(
          `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
           VALUES (?, ?, 'Name Set By Admin', 'CANDIDATE', 0, ?, 'Asia/Kolkata', ?, ?)`,
        )
        .bind(id, email, status, now, now)
        .run();
    }
  });
  afterAll(() => db.close());
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    tokenStatus = 200;
    tokenCalls = [];
  });

  async function start(next?: string) {
    const res = await app.request(`/auth/google${next ? `?next=${encodeURIComponent(next)}` : ''}`, {}, ENV);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('Location')!);
    const setCookie = res.headers.get('Set-Cookie') ?? '';
    const cookieValue = /oauth_state=([^;]+)/.exec(setCookie)![1]!;
    return { location, setCookie, cookie: `oauth_state=${cookieValue}`, cookieValue };
  }

  async function callback(query: string, cookie?: string) {
    return app.request(`/auth/callback?${query}`, cookie ? { headers: { Cookie: cookie } } : {}, ENV);
  }

  /** Full round trip with the given Google account. */
  async function signInAs(email: string, extra: Record<string, unknown> = {}, next?: string) {
    const s = await start(next);
    claims = baseClaims(email, s.location.searchParams.get('nonce')!, extra);
    return callback(`code=abc&state=${s.location.searchParams.get('state')}`, s.cookie);
  }

  const errorOf = (res: Response) => {
    expect(res.status).toBe(302);
    const loc = res.headers.get('Location')!;
    return loc.startsWith(`${APP}/#/login?error=`) ? loc.slice(`${APP}/#/login?error=`.length) : `landed:${loc}`;
  };

  describe('GET /auth/config', () => {
    it('reports googleEnabled from client id, secret and APP_URL', async () => {
      const on = await app.request('/auth/config', {}, ENV);
      expect(await on.json()).toMatchObject({ ok: true, data: { googleEnabled: true } });
      const noAppUrl = await app.request('/auth/config');
      expect(await noAppUrl.json()).toMatchObject({ ok: true, data: { googleEnabled: false } });
    });

    it('is false without a client secret or with a non-https APP_URL outside dev', () => {
      const base = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', APP_URL: APP, APP_ENV: 'staging' };
      expect(isGoogleEnabled(base)).toBe(true);
      expect(isGoogleEnabled({ ...base, GOOGLE_CLIENT_SECRET: '' })).toBe(false);
      expect(isGoogleEnabled({ ...base, GOOGLE_CLIENT_ID: ' ' })).toBe(false);
      expect(isGoogleEnabled({ ...base, APP_URL: 'http://app.example.com' })).toBe(false);
      expect(isGoogleEnabled({ ...base, APP_URL: 'http://localhost:5173', APP_ENV: 'development' })).toBe(true);
      expect(isGoogleEnabled({ ...base, APP_URL: 'javascript:alert(1)' })).toBe(false);
    });
  });

  describe('GET /auth/google (start)', () => {
    it('redirects to Google with state, nonce, PKCE S256 and the APP_URL callback', async () => {
      const { location, setCookie, cookieValue } = await start();
      expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
      const q = location.searchParams;
      expect(q.get('client_id')).toBe(CLIENT_ID);
      expect(q.get('redirect_uri')).toBe(`${APP}/auth/callback`);
      expect(q.get('response_type')).toBe('code');
      expect(q.get('scope')).toBe('openid email profile');
      expect(q.get('code_challenge_method')).toBe('S256');
      expect(q.get('state')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
      expect(q.get('nonce')).toMatch(/^[A-Za-z0-9_-]{40,}$/);

      expect(setCookie).toMatch(/HttpOnly/);
      expect(setCookie).toMatch(/Secure/);
      expect(setCookie).toMatch(/SameSite=Lax/);
      expect(setCookie).toMatch(/Path=\/auth/);
      expect(setCookie).toMatch(/Max-Age=600/);

      const flow = (await openFlow(cookieValue, SECRET))!;
      expect(flow.s).toBe(q.get('state'));
      expect(flow.n).toBe(q.get('nonce'));
      expect(q.get('code_challenge')).toBe(await pkceChallenge(flow.v));
      expect(q.get('code_challenge')).not.toContain(flow.v);
    });

    it('uses APP_URL, not the Host header, for the redirect URI', async () => {
      const res = await app.request('http://evil.example/auth/google', { headers: { Host: 'evil.example' } }, ENV);
      expect(new URL(res.headers.get('Location')!).searchParams.get('redirect_uri')).toBe(`${APP}/auth/callback`);
    });

    it('creates a fresh state and nonce per attempt', async () => {
      const a = await start();
      const b = await start();
      expect(a.location.searchParams.get('state')).not.toBe(b.location.searchParams.get('state'));
      expect(a.location.searchParams.get('nonce')).not.toBe(b.location.searchParams.get('nonce'));
    });

    it('sends the user back to the login page when Google is not configured', async () => {
      const res = await app.request('/auth/google');
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe('/#/login?error=unavailable');
    });
  });

  describe('GET /auth/callback', () => {
    it('signs in an ACTIVE user: session cookie, redirect home, audit entry, PKCE verifier sent', async () => {
      const res = await signInAs('candidate@test.com');
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe(`${APP}/#/`);
      const cookies = res.headers.get('Set-Cookie')!;
      expect(cookies).toMatch(/session=[0-9a-f-]{36}; HttpOnly; Secure; SameSite=Lax; Path=\//);
      expect(cookies).toMatch(/oauth_state=; .*Max-Age=0/);

      const sent = tokenCalls.at(-1)!;
      expect(sent.get('grant_type')).toBe('authorization_code');
      expect(sent.get('redirect_uri')).toBe(`${APP}/auth/callback`);
      expect(sent.get('client_secret')).toBe('test-client-secret');
      expect(sent.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43,128}$/);

      const audit = await db.db
        .prepare("SELECT summary FROM audit_logs WHERE action = 'auth.login' AND entity_id = ? ORDER BY rowid DESC")
        .bind(TEST_IDS.CANDIDATE_ID)
        .first<{ summary: string }>();
      expect(audit?.summary).toBe('Signed in via Google');

      // The cookie is a working session.
      const token = /session=([^;]+)/.exec(cookies)![1];
      const session = await app.request('/auth/session', { headers: { Cookie: `session=${token}` } }, ENV);
      expect(await session.json()).toMatchObject({ ok: true, data: { email: 'candidate@test.com' } });
    });

    it('matches the email case-insensitively and keeps the admin-set name', async () => {
      const res = await signInAs('  Candidate@TEST.com ');
      expect(res.headers.get('Location')).toBe(`${APP}/#/`);
      const row = await db.db
        .prepare('SELECT full_name FROM users WHERE id = ?')
        .bind(TEST_IDS.CANDIDATE_ID)
        .first<{ full_name: string }>();
      expect(row?.full_name).toBe('Test Candidate');
    });

    it('turns an INVITED user ACTIVE on first sign-in', async () => {
      const res = await signInAs('invited@test.com');
      expect(res.headers.get('Location')).toBe(`${APP}/#/`);
      const row = await db.db
        .prepare('SELECT status, email_verified, last_login_at, full_name FROM users WHERE email = ?')
        .bind('invited@test.com')
        .first<{ status: string; email_verified: number; last_login_at: string | null; full_name: string }>();
      expect(row).toMatchObject({ status: 'ACTIVE', email_verified: 1, full_name: 'Name Set By Admin' });
      expect(row?.last_login_at).toBeTruthy();
    });

    it('returns to a safe in-app path, and ignores unsafe ones', async () => {
      expect((await signInAs('candidate@test.com', {}, '/candidate/slots')).headers.get('Location')).toBe(
        `${APP}/#/candidate/slots`,
      );
      for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', '/a?x=1', '/%2F%2Fevil']) {
        expect((await signInAs('candidate@test.com', {}, bad)).headers.get('Location')).toBe(`${APP}/#/`);
      }
    });

    it('refuses unknown users (invite-only) but lets the verified address request access', async () => {
      const res = await signInAs('stranger@example.com', { name: 'Str\u202Eanger Person' });
      expect(errorOf(res)).toBe('not_registered&request=1');
      const row = await db.db.prepare('SELECT id FROM users WHERE email = ?').bind('stranger@example.com').first();
      expect(row).toBeNull();
      const cookies = res.headers.get('Set-Cookie')!;
      expect(cookies).not.toMatch(/(^|, )session=/);
      const proof = /access_proof=([^;]+); HttpOnly; Secure; SameSite=Lax; Path=\/auth; Max-Age=900/.exec(cookies);
      expect(proof).toBeTruthy();
      const opened = await openProof(proof![1], SECRET);
      expect(opened).toMatchObject({ e: 'stranger@example.com', s: 'GOOGLE', n: 'Stranger Person' });
    });

    it('an unverified Google email gets no access-request proof', async () => {
      const res = await signInAs('stranger2@example.com', { email_verified: false });
      expect(errorOf(res)).toBe('not_verified');
      expect(res.headers.get('Set-Cookie') ?? '').not.toMatch(/access_proof=/);
    });

    it('refuses suspended users without creating a session', async () => {
      expect(errorOf(await signInAs('suspended@test.com'))).toBe('suspended');
      const n = await db.db
        .prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?')
        .bind('usr_suspend0001')
        .first<{ n: number }>();
      expect(n?.n).toBe(0);
    });

    it('refuses unverified Google emails', async () => {
      for (const email_verified of [false, undefined, 'true']) {
        expect(errorOf(await signInAs('candidate@test.com', { email_verified })), String(email_verified)).toBe(
          'not_verified',
        );
      }
    });

    it('rejects a missing, wrong or tampered state', async () => {
      const s = await start();
      const state = s.location.searchParams.get('state')!;
      claims = baseClaims('candidate@test.com', s.location.searchParams.get('nonce')!);
      expect(errorOf(await callback(`code=abc&state=${state}`))).toBe('expired');
      expect(errorOf(await callback(`code=abc&state=${state}x`, s.cookie))).toBe('expired');
      expect(errorOf(await callback('code=abc', s.cookie))).toBe('expired');
      // A cookie forged without the server secret.
      const forged = await sealFlow({ s: 'attacker', n: 'n', v: 'v', r: '/' }, 'wrong-secret');
      expect(errorOf(await callback('code=abc&state=attacker', `oauth_state=${forged}`))).toBe('expired');
      expect(tokenCalls).toHaveLength(0);
    });

    it('reports a missing code, a cancelled consent and a failed exchange', async () => {
      const s = await start();
      const state = s.location.searchParams.get('state');
      expect(errorOf(await callback(`state=${state}`, s.cookie))).toBe('failed');
      expect(errorOf(await callback(`error=access_denied&state=${state}`, s.cookie))).toBe('cancelled');
      tokenStatus = 400;
      expect(errorOf(await callback(`code=abc&state=${state}`, s.cookie))).toBe('failed');
    });

    it('rejects ID tokens with the wrong nonce, audience, issuer or expiry', async () => {
      expect(errorOf(await signInAs('candidate@test.com', { nonce: 'other' }))).toBe('expired');
      expect(errorOf(await signInAs('candidate@test.com', { aud: 'someone-else' }))).toBe('failed');
      expect(errorOf(await signInAs('candidate@test.com', { iss: 'https://evil.example' }))).toBe('failed');
      expect(errorOf(await signInAs('candidate@test.com', { exp: Math.floor(Date.now() / 1000) - 3600 }))).toBe(
        'expired',
      );
    });
  });

  it('with open self sign-up creates only an ACTIVE CANDIDATE with a cleaned name, like the email code', async () => {
    const fresh = await createTestDb();
    try {
      await fresh.db
        .prepare("INSERT INTO system_settings (key, value, updated_by) VALUES ('registrationMode', ?, 'test')")
        .bind(JSON.stringify('OPEN_SELF_SIGNUP'))
        .run();
      const freshApp = createTestApp(fresh.db);
      const s = await freshApp.request('/auth/google', {}, ENV);
      const loc = new URL(s.headers.get('Location')!);
      const cookie = /oauth_state=[^;]+/.exec(s.headers.get('Set-Cookie')!)![0];
      claims = baseClaims('New.Person@Example.com', loc.searchParams.get('nonce')!, {
        name: 'Zo\u00eb \u{1F600}\u202E Smith\u200B',
        // Claims Google never sends must not matter.
        role: 'FOUNDER',
      });
      const res = await freshApp.request(
        `/auth/callback?code=abc&state=${loc.searchParams.get('state')}`,
        { headers: { Cookie: cookie } },
        ENV,
      );
      expect(res.headers.get('Location')).toBe(`${APP}/#/`);
      const row = await fresh.db
        .prepare('SELECT role, status, full_name FROM users WHERE email = ?')
        .bind('new.person@example.com')
        .first<{ role: string; status: string; full_name: string }>();
      expect(row).toMatchObject({ role: 'CANDIDATE', status: 'ACTIVE' });
      expect(row!.full_name).not.toMatch(/[\u{1F600}\u202E\u200B]/u);
      expect(row!.full_name).toContain('Zo\u00eb');
    } finally {
      fresh.close();
    }
  });

  it('bootstraps the founder from FOUNDER_EMAIL on an empty database', async () => {
    const fresh = await createTestDb();
    try {
      const freshApp = createTestApp(fresh.db);
      const s = await freshApp.request('/auth/google', {}, ENV);
      const loc = new URL(s.headers.get('Location')!);
      const cookie = /oauth_state=[^;]+/.exec(s.headers.get('Set-Cookie')!)![0];
      claims = baseClaims('Founder@Test.com', loc.searchParams.get('nonce')!);
      const res = await freshApp.request(
        `/auth/callback?code=abc&state=${loc.searchParams.get('state')}`,
        { headers: { Cookie: cookie } },
        ENV,
      );
      expect(res.headers.get('Location')).toBe(`${APP}/#/`);
      const row = await fresh.db
        .prepare('SELECT role, status FROM users WHERE email = ?')
        .bind('founder@test.com')
        .first<{ role: string; status: string }>();
      expect(row).toEqual({ role: 'FOUNDER', status: 'ACTIVE' });
    } finally {
      fresh.close();
    }
  });
});

describe('Google sign-in helpers', () => {
  it('safeReturnPath only allows plain app paths', () => {
    expect(safeReturnPath('/admin/users')).toBe('/admin/users');
    expect(safeReturnPath(undefined)).toBe('/');
    expect(safeReturnPath('/login')).toBe('/');
    expect(safeReturnPath('//evil.com')).toBe('/');
    expect(safeReturnPath('/' + 'a'.repeat(200))).toBe('/');
  });

  it('validateIdToken accepts an audience list only with a matching azp', () => {
    const now = Date.now();
    const c = baseClaims('a@b.co', 'n');
    const tok = (x: Record<string, unknown>) => idToken({ ...c, ...x });
    expect(validateIdToken(tok({ aud: [CLIENT_ID, 'other'], azp: CLIENT_ID }), CLIENT_ID, 'n', now).email).toBe(
      'a@b.co',
    );
    expect(() => validateIdToken(tok({ aud: [CLIENT_ID, 'other'], azp: 'other' }), CLIENT_ID, 'n', now)).toThrow();
    expect(() => validateIdToken('not-a-jwt', CLIENT_ID, 'n', now)).toThrow();
  });
});

describe('auth rate limit and Google routes', () => {
  it('limits /auth/google and /auth/callback but not /auth/config', async () => {
    const app = new Hono();
    app.use('/auth/*', authRateLimit());
    app.get('/auth/*', (c) => c.text('ok'));
    const hit = (path: string) => app.request(path, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    for (let i = 0; i < 10; i++) {
      await hit('/auth/google');
      await hit('/auth/config');
    }
    expect((await hit('/auth/google')).status).toBe(429);
    expect((await hit('/auth/config')).status).toBe(200);
  });
});
