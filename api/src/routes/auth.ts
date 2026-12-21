import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { eq, and, isNull, gt, sql, desc } from 'drizzle-orm';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { hashToken, hashWithPepper, generateId, generateOtp, timingSafeEqual } from '../lib/crypto';
import { normalizeEmail, isValidEmail } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { loadSettings } from '../services/settings';
import { sendEmail, emailApiUrl } from '../services/email';
import { getDb } from '../db/drizzle';
import * as schema from '../db/schema';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo | null } };

const OTP_TTL_SECONDS = 600;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL_ADMIN_HOURS = 72;
const SESSION_TTL_USER_HOURS = 24;

/** Rows changed by a Drizzle `.run()` on D1 (the sql.js test fake reports it too). */
function changes(result: unknown): number {
  return (result as { meta?: { changes?: number } }).meta?.changes ?? 0;
}

const OAUTH_STATE_COOKIE = 'oauth_state';
const OAUTH_STATE_TTL_SECONDS = 600;

function randomState(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function toUserDTO(u: typeof schema.users.$inferSelect) {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    role: u.role,
    emailVerified: !!u.emailVerified,
    status: u.status,
    timezone: u.timezone,
    lastLoginAt: u.lastLoginAt || null,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

async function createSession(
  db: ReturnType<typeof getDb>,
  rawD1: D1Database,
  userId: string,
  role: string,
  secret: string,
): Promise<{ rawToken: string; expiresAt: Date }> {
  const rawToken = crypto.randomUUID();
  const tokenHash = await hashToken(rawToken, secret);
  const isAdmin = role === 'FOUNDER' || role === 'CO_FOUNDER';
  const ttlHours = isAdmin ? SESSION_TTL_ADMIN_HOURS : SESSION_TTL_USER_HOURS;
  const expiresAt = new Date(Date.now() + ttlHours * 3600_000);
  await db
    .insert(schema.sessions)
    .values({
      tokenHash,
      userId,
      expiresAt: expiresAt.toISOString(),
    })
    .run();
  return { rawToken, expiresAt };
}

function setSessionCookie(c: { header: (n: string, v: string) => void }, value: string, expires: Date) {
  c.header('Set-Cookie', `session=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Expires=${expires.toUTCString()}`);
}

/**
 * Bootstrap the first admin: on a fresh database registration is invite-only,
 * so nobody could ever sign in. The configured FOUNDER_EMAIL (and only that
 * address) is provisioned as an ACTIVE FOUNDER the first time it asks for a
 * code. Existing users are never touched or promoted, and ON CONFLICT keeps
 * concurrent requests from creating duplicates.
 */
export async function ensureFounderUser(
  db: ReturnType<typeof getDb>,
  founderEmail: string | undefined,
  email: string,
): Promise<void> {
  const founder = normalizeEmail(founderEmail ?? '');
  if (!founder || founder !== email) return;

  const existing = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .get();
  if (existing) return;

  const userId = generateId('usr');
  const now = new Date().toISOString();
  const result = await db
    .insert(schema.users)
    .values({
      id: userId,
      email,
      fullName: email.split('@')[0]!,
      role: 'FOUNDER',
      emailVerified: false,
      status: 'ACTIVE',
      timezone: 'Asia/Kolkata',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: schema.users.email })
    .run();

  if ((result as { meta?: { changes?: number } }).meta?.changes) {
    await appendAudit(
      db,
      null,
      'user.founder_bootstrap',
      'user',
      userId,
      'Provisioned founder account from FOUNDER_EMAIL',
      { role: 'FOUNDER' },
    );
  }
}

export function authRoutes() {
  const app = new Hono<HonoEnv>();

  app.post('/request-otp', async (c) => {
    const body = await readJsonObject(c);
    const email = normalizeEmail(body.email ?? '');
    if (!isValidEmail(email)) throw new AppError('VALIDATION_ERROR', 'Please enter a valid email address.');

    const db = getDb(c.env.DB);
    const genericOk = ok(c, { sent: true, expiresInSeconds: OTP_TTL_SECONDS });

    const fiveMinAgo = new Date(Date.now() - 300_000).toISOString();
    const recentCount = await db.get<{ cnt: number }>(
      sql`SELECT COUNT(*) as cnt FROM auth_challenges WHERE email = ${email} AND created_at > ${fiveMinAgo}`,
    );
    if (recentCount && recentCount.cnt >= 3) {
      throw new AppError('RATE_LIMITED', 'Too many code requests. Please wait a few minutes.');
    }

    await ensureFounderUser(db, c.env.FOUNDER_EMAIL, email);

    const user = await db.select().from(schema.users).where(eq(schema.users.email, email)).get();
    if (user && user.status === 'SUSPENDED') return genericOk;

    if (!user) {
      const settings = await loadSettings(db);
      if (settings.registrationMode !== 'OPEN_SELF_SIGNUP') return genericOk;
    }

    const otpCode = generateOtp();
    const codeHash = await hashWithPepper(otpCode, `otp|${email}`, c.env.OTP_PEPPER);
    const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000).toISOString();

    await db
      .insert(schema.authChallenges)
      .values({
        id: generateId('otp'),
        email,
        codeHash,
        expiresAt,
      })
      .run();

    // Delivery failures (including a missing RESEND_API_KEY) are logged without
    // the recipient address and never change the response, so the endpoint
    // cannot be used to probe which emails are registered.
    try {
      await sendEmail(
        c.env.RESEND_API_KEY,
        email,
        'Your Mentorship Platform verification code',
        `Your one-time verification code is: ${otpCode}\n\nThis code expires in 10 minutes. If you did not request it, ignore this email.`,
        c.env.EMAIL_FROM || undefined,
        emailApiUrl(c.env),
      );
    } catch (err) {
      console.error(
        JSON.stringify({ event: 'otp_email_failed', requestId: c.get('requestId'), error: (err as Error).message }),
      );
    }

    return genericOk;
  });

  app.post('/verify-otp', async (c) => {
    const body = await readJsonObject(c);
    const email = normalizeEmail(body.email ?? '');
    const code = String(body.code ?? '').trim();
    if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
      throw new AppError('VALIDATION_ERROR', 'Enter a valid email and 6-digit code.');
    }

    const db = getDb(c.env.DB);
    const challenge = await db
      .select()
      .from(schema.authChallenges)
      .where(and(eq(schema.authChallenges.email, email), isNull(schema.authChallenges.consumedAt)))
      .orderBy(desc(schema.authChallenges.createdAt))
      .limit(1)
      .get();

    if (!challenge) throw new AppError('UNAUTHORIZED', 'Verification code is invalid or expired.');
    if (new Date(challenge.expiresAt).getTime() < Date.now())
      throw new AppError('UNAUTHORIZED', 'Verification code has expired.');
    // Reserve an attempt atomically *before* comparing the code. A read-then-write
    // counter lets parallel requests all see the same `attempts` and blow past
    // the cap; this conditional UPDATE lets at most OTP_MAX_ATTEMPTS through.
    const reserved = await db
      .update(schema.authChallenges)
      .set({ attempts: sql`${schema.authChallenges.attempts} + 1` })
      .where(
        and(
          eq(schema.authChallenges.id, challenge.id),
          sql`${schema.authChallenges.attempts} < ${OTP_MAX_ATTEMPTS}`,
          isNull(schema.authChallenges.consumedAt),
        ),
      )
      .run();
    if (!changes(reserved)) throw new AppError('RATE_LIMITED', 'Too many invalid attempts. Request a new code.');

    const expectedHash = await hashWithPepper(code, `otp|${email}`, c.env.OTP_PEPPER);
    if (!timingSafeEqual(expectedHash, challenge.codeHash)) {
      throw new AppError('UNAUTHORIZED', 'Incorrect verification code.');
    }

    // Consume exactly once: concurrent requests with the right code race here
    // and only the one that flips consumed_at may mint a session.
    const consumedAt = new Date().toISOString();
    const consumed = await db
      .update(schema.authChallenges)
      .set({ consumedAt })
      .where(and(eq(schema.authChallenges.id, challenge.id), isNull(schema.authChallenges.consumedAt)))
      .run();
    if (!changes(consumed)) throw new AppError('UNAUTHORIZED', 'Verification code is invalid or expired.');
    // Retire every other outstanding code for this email. Only the newest unconsumed code is
    // checked, so once it was used an older, still-unexpired code became the "newest" and could
    // sign in again within its 10 minutes.
    await db
      .update(schema.authChallenges)
      .set({ consumedAt })
      .where(and(eq(schema.authChallenges.email, email), isNull(schema.authChallenges.consumedAt)))
      .run();

    await ensureFounderUser(db, c.env.FOUNDER_EMAIL, email);

    let user = await db.select().from(schema.users).where(eq(schema.users.email, email)).get();
    const settings = await loadSettings(db);

    if (!user && settings.registrationMode === 'OPEN_SELF_SIGNUP') {
      const userId = generateId('usr');
      const now = new Date().toISOString();
      await db
        .insert(schema.users)
        .values({
          id: userId,
          email,
          fullName: email.split('@')[0]!,
          role: 'CANDIDATE',
          emailVerified: true,
          status: 'ACTIVE',
          timezone: 'Asia/Kolkata',
          lastLoginAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      user = await db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
    }

    if (!user || user.status === 'SUSPENDED') throw new AppError('FORBIDDEN', 'Account is not active.');

    const now = new Date().toISOString();
    await c.env.DB.prepare(
      "UPDATE users SET email_verified = 1, status = 'ACTIVE', last_login_at = ?, updated_at = ? WHERE id = ?",
    )
      .bind(now, now, user.id)
      .run();

    const sess = await createSession(db, c.env.DB, user.id, user.role, c.env.SESSION_SECRET);
    const updatedUser = await db.select().from(schema.users).where(eq(schema.users.id, user.id)).get();

    await appendAudit(
      db,
      {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        status: 'ACTIVE',
        timezone: user.timezone,
      } as unknown as ActorInfo,
      'auth.login',
      'user',
      user.id,
      'Signed in via Email OTP',
    );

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
    // CSRF protection for the OAuth round trip: the callback must present the
    // same random state in the query string and in this browser-bound cookie,
    // so an attacker cannot log a victim into the attacker's account.
    const state = randomState();
    url.searchParams.set('state', state);
    c.header(
      'Set-Cookie',
      `${OAUTH_STATE_COOKIE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=${OAUTH_STATE_TTL_SECONDS}`,
    );
    return c.redirect(url.toString());
  });

  app.get('/callback', async (c) => {
    if (!c.env.GOOGLE_CLIENT_ID) throw new AppError('INTERNAL_ERROR', 'Google sign-in is not configured.');
    const code = c.req.query('code');
    if (!code) throw new AppError('VALIDATION_ERROR', 'Missing authorization code.');

    const state = c.req.query('state') ?? '';
    const expectedState = getCookie(c, OAUTH_STATE_COOKIE) ?? '';
    if (!state || !expectedState || !timingSafeEqual(state, expectedState)) {
      throw new AppError('UNAUTHORIZED', 'Sign-in session expired or invalid. Please try again.');
    }

    const db = getDb(c.env.DB);
    const origin = c.env.CORS_ORIGIN?.split(',')[0]?.trim() || '';
    const redirectUri = `${origin}/auth/callback`;

    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: c.env.GOOGLE_CLIENT_ID,
        client_secret: c.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenResp.ok) throw new AppError('UNAUTHORIZED', 'Failed to exchange authorization code.');

    const tokens = (await tokenResp.json()) as { id_token?: string };
    if (!tokens.id_token) throw new AppError('UNAUTHORIZED', 'Missing ID token.');

    const payloadB64 = tokens.id_token.split('.')[1]!;
    const payload = JSON.parse(atob(payloadB64.replace(/-/g, '+').replace(/_/g, '/')));
    const email = normalizeEmail(payload.email ?? '');
    if (!email) throw new AppError('UNAUTHORIZED', 'No email in Google token.');
    // Only trust addresses Google has verified; otherwise anyone could claim a
    // registered user's email on an unverified Google account.
    if (payload.email_verified !== true)
      throw new AppError('UNAUTHORIZED', 'Your Google email address is not verified.');

    let user = await db.select().from(schema.users).where(eq(schema.users.email, email)).get();
    const settings = await loadSettings(db);

    if (!user && settings.registrationMode === 'OPEN_SELF_SIGNUP') {
      const userId = generateId('usr');
      const now = new Date().toISOString();
      await db
        .insert(schema.users)
        .values({
          id: userId,
          email,
          fullName: payload.name || email.split('@')[0]!,
          role: 'CANDIDATE',
          emailVerified: true,
          status: 'ACTIVE',
          timezone: 'Asia/Kolkata',
          lastLoginAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      user = await db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
    }

    if (!user) throw new AppError('FORBIDDEN', 'You are not registered. Contact an administrator.');
    if (user.status === 'SUSPENDED') throw new AppError('FORBIDDEN', 'Account is suspended.');

    const now = new Date().toISOString();
    await db.run(
      sql`UPDATE users SET email_verified = 1, status = 'ACTIVE', full_name = COALESCE(NULLIF(${payload.name || ''}, ''), full_name), last_login_at = ${now}, updated_at = ${now} WHERE id = ${user.id}`,
    );

    const sess = await createSession(db, c.env.DB, user.id, user.role, c.env.SESSION_SECRET);
    setSessionCookie(c, sess.rawToken, sess.expiresAt);
    c.header('Set-Cookie', `${OAUTH_STATE_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=0`, {
      append: true,
    });
    return c.redirect(`${origin}/#/dashboard`);
  });

  app.post('/logout', async (c) => {
    const sessionToken = getCookie(c, '__Host-session') ?? getCookie(c, 'session');
    if (sessionToken) {
      const db = getDb(c.env.DB);
      const tokenHash = await hashToken(sessionToken, c.env.SESSION_SECRET);
      await db
        .update(schema.sessions)
        .set({ revokedAt: new Date().toISOString() })
        .where(eq(schema.sessions.tokenHash, tokenHash))
        .run();
    }
    c.header('Set-Cookie', 'session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
    return ok(c, { revoked: true });
  });

  app.get('/session', async (c) => {
    const sessionToken = getCookie(c, '__Host-session') ?? getCookie(c, 'session');
    if (!sessionToken) throw new AppError('UNAUTHORIZED', 'No active session.');

    const db = getDb(c.env.DB);
    const tokenHash = await hashToken(sessionToken, c.env.SESSION_SECRET);
    const now = new Date().toISOString();

    const result = await db
      .select()
      .from(schema.sessions)
      .innerJoin(schema.users, eq(schema.sessions.userId, schema.users.id))
      .where(
        and(
          eq(schema.sessions.tokenHash, tokenHash),
          isNull(schema.sessions.revokedAt),
          gt(schema.sessions.expiresAt, now),
        ),
      )
      .get();

    if (!result || result.users.status !== 'ACTIVE') throw new AppError('UNAUTHORIZED', 'Session expired or invalid.');
    return ok(c, toUserDTO(result.users));
  });

  return app;
}
