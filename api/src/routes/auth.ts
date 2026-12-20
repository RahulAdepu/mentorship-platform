import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { hashToken, hashWithPepper, generateId, generateOtp, timingSafeEqual } from '../lib/crypto';
import { normalizeEmail, isValidEmail } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { loadSettings } from '../services/settings';
import { sendEmail } from '../services/email';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo | null } };

const OTP_TTL_SECONDS = 600;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL_ADMIN_HOURS = 72;
const SESSION_TTL_USER_HOURS = 24;

function toUserDTO(u: Record<string, unknown>) {
  return {
    id: u.id as string,
    email: u.email as string,
    fullName: u.full_name as string,
    role: u.role as string,
    emailVerified: !!(u.email_verified),
    status: u.status as string,
    timezone: u.timezone as string,
    lastLoginAt: (u.last_login_at as string) || null,
    createdAt: u.created_at as string,
    updatedAt: u.updated_at as string,
  };
}

async function createSession(db: D1Database, userId: string, role: string, secret: string): Promise<{ rawToken: string; expiresAt: Date }> {
  const rawToken = crypto.randomUUID();
  const tokenHash = await hashToken(rawToken, secret);
  const isAdmin = role === 'FOUNDER' || role === 'CO_FOUNDER';
  const ttlHours = isAdmin ? SESSION_TTL_ADMIN_HOURS : SESSION_TTL_USER_HOURS;
  const expiresAt = new Date(Date.now() + ttlHours * 3600_000);
  await db.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
  ).bind(tokenHash, userId, expiresAt.toISOString()).run();
  return { rawToken, expiresAt };
}

function setSessionCookie(c: { header: (n: string, v: string) => void }, value: string, expires: Date) {
  c.header('Set-Cookie', `session=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Expires=${expires.toUTCString()}`);
}

export function authRoutes() {
  const app = new Hono<HonoEnv>();

  app.post('/request-otp', async (c) => {
    const body = await c.req.json();
    const email = normalizeEmail(body.email ?? '');
    if (!isValidEmail(email)) throw new AppError('VALIDATION_ERROR', 'Please enter a valid email address.');

    const db = c.env.DB;
    const genericOk = ok(c, { sent: true, expiresInSeconds: OTP_TTL_SECONDS });

    const fiveMinAgo = new Date(Date.now() - 300_000).toISOString();
    const recentCount = await db.prepare(
      'SELECT COUNT(*) as cnt FROM auth_challenges WHERE email = ? AND created_at > ?'
    ).bind(email, fiveMinAgo).first() as { cnt: number } | null;
    if (recentCount && recentCount.cnt >= 3) {
      throw new AppError('RATE_LIMITED', 'Too many code requests. Please wait a few minutes.');
    }

    const user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    if (user && user.status === 'SUSPENDED') return genericOk;

    if (!user) {
      const settings = await loadSettings(db);
      if (settings.registrationMode !== 'OPEN_SELF_SIGNUP') return genericOk;
    }

    const otpCode = generateOtp();
    const codeHash = await hashWithPepper(otpCode, `otp|${email}`, c.env.OTP_PEPPER);
    const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000).toISOString();

    await db.prepare(
      'INSERT INTO auth_challenges (id, email, code_hash, expires_at) VALUES (?, ?, ?, ?)'
    ).bind(generateId('otp'), email, codeHash, expiresAt).run();

    try {
      await sendEmail(c.env.RESEND_API_KEY, email, 'Your Mentorship Platform verification code',
        `Your one-time verification code is: ${otpCode}\n\nThis code expires in 10 minutes. If you did not request it, ignore this email.`);
    } catch (err) {
      console.error('Failed to send OTP email:', err);
    }

    return genericOk;
  });

  app.post('/verify-otp', async (c) => {
    const body = await c.req.json();
    const email = normalizeEmail(body.email ?? '');
    const code = String(body.code ?? '').trim();
    if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
      throw new AppError('VALIDATION_ERROR', 'Enter a valid email and 6-digit code.');
    }

    const db = c.env.DB;
    const challenge = await db.prepare(
      'SELECT * FROM auth_challenges WHERE email = ? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1'
    ).bind(email).first();

    if (!challenge) throw new AppError('UNAUTHORIZED', 'Verification code is invalid or expired.');
    if (new Date(challenge.expires_at as string).getTime() < Date.now()) throw new AppError('UNAUTHORIZED', 'Verification code has expired.');
    if ((challenge.attempts as number) >= OTP_MAX_ATTEMPTS) throw new AppError('RATE_LIMITED', 'Too many invalid attempts. Request a new code.');

    const expectedHash = await hashWithPepper(code, `otp|${email}`, c.env.OTP_PEPPER);
    if (!timingSafeEqual(expectedHash, challenge.code_hash as string)) {
      await db.prepare('UPDATE auth_challenges SET attempts = attempts + 1 WHERE id = ?').bind(challenge.id).run();
      throw new AppError('UNAUTHORIZED', 'Incorrect verification code.');
    }

    let user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    const settings = await loadSettings(db);

    if (!user && settings.registrationMode === 'OPEN_SELF_SIGNUP') {
      const userId = generateId('usr');
      const now = new Date().toISOString();
      await db.prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, last_login_at, created_at, updated_at)
         VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata', ?, ?, ?)`
      ).bind(userId, email, email.split('@')[0], now, now, now).run();
      user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
    }

    if (!user || user.status === 'SUSPENDED') throw new AppError('FORBIDDEN', 'Account is not active.');

    const now = new Date().toISOString();
    await db.batch([
      db.prepare('UPDATE auth_challenges SET consumed_at = ? WHERE id = ?').bind(now, challenge.id),
      db.prepare("UPDATE users SET email_verified = 1, status = 'ACTIVE', last_login_at = ?, updated_at = ? WHERE id = ?").bind(now, now, user.id),
    ]);

    const sess = await createSession(db, user.id as string, user.role as string, c.env.SESSION_SECRET);
    const updatedUser = await db.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();

    await appendAudit(db, { id: user.id, email: user.email, fullName: user.full_name, role: user.role, status: 'ACTIVE', timezone: user.timezone } as unknown as ActorInfo, 'auth.login', 'user', user.id as string, 'Signed in via Email OTP');

    setSessionCookie(c, sess.rawToken, sess.expiresAt);
    return ok(c, { token: sess.rawToken, expiresAt: sess.expiresAt.toISOString(), user: toUserDTO(updatedUser!) });
  });

  app.get('/google', async (c) => {
    const clientId = c.env.GOOGLE_CLIENT_ID;
    if (!clientId) throw new AppError('INTERNAL_ERROR', 'Google sign-in is not configured.');
    const origin = c.env.CORS_ORIGIN?.split(',')[0]?.trim() || '';
    const redirectUri = `${origin}/auth/callback`;
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('access_type', 'online');
    url.searchParams.set('prompt', 'select_account');
    return c.redirect(url.toString());
  });

  app.get('/callback', async (c) => {
    const code = c.req.query('code');
    if (!code) throw new AppError('VALIDATION_ERROR', 'Missing authorization code.');

    const db = c.env.DB;
    const origin = c.env.CORS_ORIGIN?.split(',')[0]?.trim() || '';
    const redirectUri = `${origin}/auth/callback`;

    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: c.env.GOOGLE_CLIENT_ID, client_secret: c.env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
    });
    if (!tokenResp.ok) throw new AppError('UNAUTHORIZED', 'Failed to exchange authorization code.');

    const tokens = await tokenResp.json() as { id_token?: string };
    if (!tokens.id_token) throw new AppError('UNAUTHORIZED', 'Missing ID token.');

    const payloadB64 = tokens.id_token.split('.')[1]!;
    const payload = JSON.parse(atob(payloadB64.replace(/-/g, '+').replace(/_/g, '/')));
    const email = normalizeEmail(payload.email ?? '');
    if (!email) throw new AppError('UNAUTHORIZED', 'No email in Google token.');

    let user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    const settings = await loadSettings(db);

    if (!user && settings.registrationMode === 'OPEN_SELF_SIGNUP') {
      const userId = generateId('usr');
      const now = new Date().toISOString();
      await db.prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, last_login_at, created_at, updated_at)
         VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata', ?, ?, ?)`
      ).bind(userId, email, payload.name || email.split('@')[0], now, now, now).run();
      user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
    }

    if (!user) throw new AppError('FORBIDDEN', 'You are not registered. Contact an administrator.');
    if (user.status === 'SUSPENDED') throw new AppError('FORBIDDEN', 'Account is suspended.');

    const now = new Date().toISOString();
    await db.prepare("UPDATE users SET email_verified = 1, status = 'ACTIVE', full_name = COALESCE(NULLIF(?, ''), full_name), last_login_at = ?, updated_at = ? WHERE id = ?")
      .bind(payload.name || '', now, now, user.id).run();

    const sess = await createSession(db, user.id as string, user.role as string, c.env.SESSION_SECRET);
    setSessionCookie(c, sess.rawToken, sess.expiresAt);
    return c.redirect(`${origin}/#/dashboard`);
  });

  app.post('/logout', async (c) => {
    const sessionToken = getCookie(c, '__Host-session') ?? getCookie(c, 'session');
    if (sessionToken) {
      const tokenHash = await hashToken(sessionToken, c.env.SESSION_SECRET);
      await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?').bind(new Date().toISOString(), tokenHash).run();
    }
    c.header('Set-Cookie', 'session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
    return ok(c, { revoked: true });
  });

  app.get('/session', async (c) => {
    const sessionToken = getCookie(c, '__Host-session') ?? getCookie(c, 'session');
    if (!sessionToken) throw new AppError('UNAUTHORIZED', 'No active session.');

    const tokenHash = await hashToken(sessionToken, c.env.SESSION_SECRET);
    const session = await c.env.DB.prepare(
      `SELECT u.* FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?`
    ).bind(tokenHash, new Date().toISOString()).first();

    if (!session || session.status !== 'ACTIVE') throw new AppError('UNAUTHORIZED', 'Session expired or invalid.');
    return ok(c, toUserDTO(session));
  });

  return app;
}
