import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { eq, and, isNull, gt, sql, desc, ne } from 'drizzle-orm';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { hashToken, hashWithPepper, generateId, generateOtp, timingSafeEqual } from '../lib/crypto';
import { normalizeEmail, isValidEmail } from '../lib/validate';
import { coercePersonName } from '../../../shared/identity';
import { ok } from '../lib/response';
import { toUserDTO } from '../lib/user-dto';
import { appendAudit } from '../db/audit';
import { loadSettings } from '../services/settings';
import { sendEmail, emailApiUrl } from '../services/email';
import { renderOtpEmail } from '../services/system-emails';
import { appUrlFrom } from '../services/booking-email';
import { getDb } from '../db/drizzle';
// Sign-in also accepts an alias: the old email of an account merged into this one (docs/ACCOUNT_MERGE.md).
import { findUserByLoginEmail } from '../services/email-aliases';
import { proofCookie, sealProof } from '../services/access-requests';
import * as schema from '../db/schema';
import {
  appOrigin,
  buildAuthUrl,
  CLEAR_FLOW_COOKIE,
  exchangeCode,
  flowCookie,
  GoogleLoginFailure,
  isGoogleEnabled,
  newFlow,
  OAUTH_COOKIE,
  openFlow,
  sealFlow,
  type GoogleLoginError,
} from '../services/oauth-google';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo | null } };

const OTP_TTL_SECONDS = 600;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL_ADMIN_HOURS = 72;
const SESSION_TTL_USER_HOURS = 24;

/** Rows changed by a Drizzle `.run()` on D1 (the sql.js test fake reports it too). */
function changes(result: unknown): number {
  return (result as { meta?: { changes?: number } }).meta?.changes ?? 0;
}

/** `${APP_URL}/#/login?error=<code>`; without a usable APP_URL, a relative path (same origin via the proxy). */
function loginErrorUrl(origin: string | null, code: GoogleLoginError): string {
  return `${origin ?? ''}/#/login?error=${code}`;
}

type User = typeof schema.users.$inferSelect;

/**
 * Open self sign-up (registrationMode OPEN_SELF_SIGNUP, off by default): a new ACTIVE CANDIDATE, never a
 * staff role. Used by both the email code and Google so the two paths cannot drift apart. `name` must
 * already be clean (coercePersonName); empty falls back to the email's local part, as before.
 */
async function createSelfSignupUser(
  db: ReturnType<typeof getDb>,
  email: string,
  name: string,
): Promise<User | undefined> {
  const userId = generateId('usr');
  const now = new Date().toISOString();
  await db
    .insert(schema.users)
    .values({
      id: userId,
      email,
      fullName: name || email.split('@')[0]!,
      role: 'CANDIDATE',
      emailVerified: true,
      status: 'ACTIVE',
      timezone: 'Asia/Kolkata',
      lastLoginAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: schema.users.email })
    .run();
  return db.select().from(schema.users).where(eq(schema.users.email, email)).get();
}

/**
 * Shared by the email code and Google: mark the address verified, turn INVITED into ACTIVE, mint a
 * session and write the audit entry. The status guard is in the UPDATE itself, so a user suspended
 * between the lookup and here gets no session (returns null).
 */
async function completeSignIn(
  db: ReturnType<typeof getDb>,
  user: User,
  method: 'Email OTP' | 'Google',
  sessionSecret: string,
): Promise<{ sess: { rawToken: string; expiresAt: Date }; user: User } | null> {
  const now = new Date().toISOString();
  const activated = await db
    .update(schema.users)
    .set({ emailVerified: true, status: 'ACTIVE', lastLoginAt: now, updatedAt: now })
    .where(and(eq(schema.users.id, user.id), ne(schema.users.status, 'SUSPENDED')))
    .run();
  if (!changes(activated)) return null;

  const sess = await createSession(db, user.id, user.role, sessionSecret);
  const updatedUser = (await db.select().from(schema.users).where(eq(schema.users.id, user.id)).get())!;

  await appendAudit(
    db,
    {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      status: 'ACTIVE',
      timezone: user.timezone,
    },
    'auth.login',
    'user',
    user.id,
    `Signed in via ${method}`,
    user.status === 'INVITED' ? { method, activated: true } : { method },
  );
  return { sess, user: updatedUser };
}

async function createSession(
  db: ReturnType<typeof getDb>,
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

function setSessionCookie(
  c: { header: (n: string, v: string, o?: { append?: boolean }) => void },
  value: string,
  expires: Date,
) {
  // Appended so it never replaces another cookie on the same response (the Google callback also clears
  // its flow cookie).
  c.header('Set-Cookie', `session=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Expires=${expires.toUTCString()}`, {
    append: true,
  });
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

    const user = await findUserByLoginEmail(db, email);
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
        purpose: 'SIGN_IN',
      })
      .run();

    // Delivery failures (including a missing RESEND_API_KEY) are logged without
    // the recipient address and never change the response, so the endpoint
    // cannot be used to probe which emails are registered.
    try {
      const mail = renderOtpEmail(otpCode, { email, name: user?.fullName }, appUrlFrom(c.env));
      await sendEmail(
        c.env.RESEND_API_KEY,
        email,
        mail.subject,
        mail.text,
        c.env.EMAIL_FROM || undefined,
        emailApiUrl(c.env),
        mail.html,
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
      .where(
        and(
          eq(schema.authChallenges.email, email),
          // Access-request codes (purpose ACCESS_REQUEST) can never sign anyone in.
          eq(schema.authChallenges.purpose, 'SIGN_IN'),
          isNull(schema.authChallenges.consumedAt),
        ),
      )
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
      .where(
        and(
          eq(schema.authChallenges.email, email),
          eq(schema.authChallenges.purpose, 'SIGN_IN'),
          isNull(schema.authChallenges.consumedAt),
        ),
      )
      .run();

    await ensureFounderUser(db, c.env.FOUNDER_EMAIL, email);

    let user = await findUserByLoginEmail(db, email);
    if (!user) {
      const settings = await loadSettings(db);
      if (settings.registrationMode === 'OPEN_SELF_SIGNUP') user = await createSelfSignupUser(db, email, '');
    }

    if (!user || user.status === 'SUSPENDED') throw new AppError('FORBIDDEN', 'Account is not active.');
    const signedIn = await completeSignIn(db, user, 'Email OTP', c.env.SESSION_SECRET);
    if (!signedIn) throw new AppError('FORBIDDEN', 'Account is not active.');
    const { sess, user: updatedUser } = signedIn;

    setSessionCookie(c, sess.rawToken, sess.expiresAt);
    return ok(c, { token: sess.rawToken, expiresAt: sess.expiresAt.toISOString(), user: toUserDTO(updatedUser) });
  });

  /** Public: lets the login page show the Google button only when it can work. */
  app.get('/config', (c) => {
    c.header('Cache-Control', 'no-store');
    return ok(c, { googleEnabled: isGoogleEnabled(c.env) });
  });

  // Start of the Google flow (full-page navigation from the login page). Path kept stable: the owner
  // registered `${APP_URL}/auth/callback` as the redirect URI in Google Cloud Console.
  app.get('/google', async (c) => {
    const origin = appOrigin(c.env);
    c.header('Cache-Control', 'no-store');
    if (!origin || !isGoogleEnabled(c.env)) return c.redirect(loginErrorUrl(origin, 'unavailable'));
    const flow = newFlow(c.req.query('next'));
    c.header('Set-Cookie', flowCookie(await sealFlow(flow, c.env.SESSION_SECRET)));
    return c.redirect(await buildAuthUrl(c.env, origin, flow));
  });

  app.get('/callback', async (c) => {
    const origin = appOrigin(c.env);
    c.header('Cache-Control', 'no-store');
    // The flow cookie is single use: clear it whatever happens.
    c.header('Set-Cookie', CLEAR_FLOW_COOKIE, { append: true });
    try {
      if (!origin || !isGoogleEnabled(c.env)) throw new GoogleLoginFailure('unavailable', 'not configured');

      // CSRF protection for the round trip: the state in the query must match the signed, browser-bound
      // cookie, so an attacker cannot complete a sign-in in a victim's browser.
      const flow = await openFlow(getCookie(c, OAUTH_COOKIE), c.env.SESSION_SECRET);
      const state = c.req.query('state') ?? '';
      if (!flow || !state || !timingSafeEqual(state, flow.s)) {
        throw new GoogleLoginFailure('expired', 'state missing or mismatched');
      }
      const googleError = c.req.query('error');
      if (googleError) {
        throw new GoogleLoginFailure(
          googleError === 'access_denied' ? 'cancelled' : 'failed',
          `google: ${googleError}`,
        );
      }
      const code = c.req.query('code');
      if (!code) throw new GoogleLoginFailure('failed', 'missing code');

      const identity = await exchangeCode(c.env, origin, code, flow);
      const email = normalizeEmail(identity.email);
      if (!isValidEmail(email)) throw new GoogleLoginFailure('not_allowed', 'unusable email');

      const db = getDb(c.env.DB);
      await ensureFounderUser(db, c.env.FOUNDER_EMAIL, email);
      let user = await findUserByLoginEmail(db, email);
      if (!user) {
        // Same rule as the email code: unknown addresses get in only when self sign-up is open.
        const settings = await loadSettings(db);
        if (settings.registrationMode === 'OPEN_SELF_SIGNUP') {
          user = await createSelfSignupUser(db, email, coercePersonName(identity.name, ''));
        }
      }
      if (!user) {
        // Invite-only and unknown, but Google verified the address: let this browser ask for access.
        // The signed proof cookie (15 min, Path=/auth) is bound to this verified email and Google name.
        const proof = await sealProof(
          { e: email, n: coercePersonName(identity.name, ''), s: 'GOOGLE', t: Date.now() },
          c.env.SESSION_SECRET,
        );
        c.header('Set-Cookie', proofCookie(proof), { append: true });
        return c.redirect(`${origin}/#/login?error=not_registered&request=1`);
      }
      if (user.status === 'SUSPENDED') throw new GoogleLoginFailure('suspended', 'suspended');

      const signedIn = await completeSignIn(db, user, 'Google', c.env.SESSION_SECRET);
      if (!signedIn) throw new GoogleLoginFailure('suspended', 'suspended during sign-in');
      setSessionCookie(c, signedIn.sess.rawToken, signedIn.sess.expiresAt);
      return c.redirect(`${origin}/#${flow.r}`);
    } catch (err) {
      const code: GoogleLoginError = err instanceof GoogleLoginFailure ? err.code : 'failed';
      console.warn(
        JSON.stringify({
          event: 'google_login_failed',
          requestId: c.get('requestId'),
          code,
          detail: (err as Error).message,
        }),
      );
      return c.redirect(loginErrorUrl(origin, code));
    }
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
