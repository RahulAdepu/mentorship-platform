/**
 * Access requests (docs/ACCESS_REQUESTS.md).
 *
 * Public (mounted at /auth/access-request; CSRF Origin check and the /auth rate limiter apply):
 *   GET  /status   what the login page should show for this browser's verified email (if any)
 *   POST /code     email a one-time ACCESS_REQUEST code (enumeration-safe: same answer for every address)
 *   POST /verify   check that code; sets the signed proof cookie
 *   POST /         submit or update the request (needs the proof cookie)
 *
 * Admin (mounted at /api/access-requests; Founder / Co-Founder):
 *   GET  /            paged list with filters and counts
 *   GET  /summary     pending count (nav badge, dashboard)
 *   POST /:id/approve { role }
 *   POST /:id/deny    { note, includeNote }
 *   POST /bulk        { ids, action: 'approve' | 'deny', role?, note?, includeNote? }
 */
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { and, desc, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { ActorInfo, Env } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { generateId, generateOtp, hashWithPepper, timingSafeEqual } from '../lib/crypto';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { getDb } from '../db/drizzle';
import * as schema from '../db/schema';
import { authorize } from '../middleware/rbac';
import { clientKey } from '../middleware/rate-limit';
import { sendEmail, emailApiUrl } from '../services/email';
import { enqueueNotifications } from '../services/notifications';
import { appUrlFrom } from '../services/booking-email';
import {
  ACCESS_PROOF_COOKIE,
  afterResponse,
  approveRequest,
  countAttempts,
  denyRequest,
  digestItems,
  digestRecipients,
  emailTag,
  findPending,
  keyHash,
  openProof,
  pendingCount,
  proofCookie,
  readSmallJson,
  recordAttempts,
  sealProof,
  statusFor,
  toAccessRequestDTO,
  verifyTurnstile,
  type AccessProof,
} from '../services/access-requests';
import { ROLES, validateEmailAddress, validatePersonName } from '../../../shared/identity';
import {
  ACCESS_MESSAGE_MAX,
  ACCESS_REQUEST_STATUSES,
  BULK_DECIDE_MAX,
  CODES_PER_EMAIL_PER_DAY,
  CODES_PER_IP_PER_HOUR,
  DECISION_NOTE_MAX,
  MAX_PENDING_REQUESTS,
  MIN_FILL_SECONDS,
  SUBMITS_PER_EMAIL_PER_DAY,
  SUBMITS_PER_IP_PER_HOUR,
  charCount,
  sanitizePlainText,
  type AccessRequestStatus,
  type BulkDecisionOutcome,
} from '../../../shared/access-requests';
import type { Role } from '../../../shared/types';

type PublicEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo | null } };
type AdminEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const CODE_TTL_SECONDS = 600;
const CODE_MAX_ATTEMPTS = 5;
/** Shared with sign-in codes: at most this many codes of any purpose per email per 5 minutes. */
const CODES_PER_EMAIL_PER_5_MIN = 3;

const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

function changes(result: unknown): number {
  return (result as { meta?: { changes?: number } }).meta?.changes ?? 0;
}

function log(event: string, fields: Record<string, unknown>) {
  console.log(JSON.stringify({ event, ...fields }));
}

const codeContext = (email: string) => `access-request|${email}`;

export function accessRequestPublicRoutes() {
  const app = new Hono<PublicEnv>();

  app.get('/status', async (c) => {
    c.header('Cache-Control', 'no-store');
    const db = getDb(c.env.DB);
    const proof = await openProof(getCookie(c, ACCESS_PROOF_COOKIE), c.env.SESSION_SECRET);
    return ok(c, await statusFor(db, c.env, proof));
  });

  /**
   * Enumeration-safe: every valid address gets the same response and the same limits. The email that
   * goes out depends on the address (a request code for a stranger, a "you already have an account"
   * note for a member, nothing for a suspended account), and is sent after the response.
   */
  app.post('/code', async (c) => {
    const body = await readSmallJson(c);
    const email = validateEmailAddress(body.email);
    if (!email.ok) throw new AppError('VALIDATION_ERROR', email.message);
    const db = getDb(c.env.DB);
    const secret = c.env.SESSION_SECRET;
    const ip = clientKey(c);
    const [emailKey, ipKey] = await Promise.all([
      keyHash('CODE_EMAIL', email.value, secret),
      keyHash('CODE_IP', ip, secret),
    ]);

    const [perIp, perEmailDay, perEmail5] = await Promise.all([
      countAttempts(db, 'CODE_IP', ipKey, HOUR_MS),
      countAttempts(db, 'CODE_EMAIL', emailKey, DAY_MS),
      countAttempts(db, 'CODE_EMAIL', emailKey, 5 * 60_000),
    ]);
    if (
      perIp >= CODES_PER_IP_PER_HOUR ||
      perEmailDay >= CODES_PER_EMAIL_PER_DAY ||
      perEmail5 >= CODES_PER_EMAIL_PER_5_MIN
    ) {
      throw new AppError('RATE_LIMITED', 'Too many code requests. Please wait a while and try again.');
    }
    await recordAttempts(db, [
      { kind: 'CODE_IP', hash: ipKey },
      { kind: 'CODE_EMAIL', hash: emailKey },
    ]);

    const user = await db
      .select({ status: schema.users.status })
      .from(schema.users)
      .where(eq(schema.users.email, email.value))
      .get();
    const isFounderEmail = (c.env.FOUNDER_EMAIL ?? '').trim().toLowerCase() === email.value;
    const apiKey = c.env.RESEND_API_KEY;
    const from = c.env.EMAIL_FROM || undefined;
    const apiUrl = emailApiUrl(c.env);
    const appUrl = appUrlFrom(c.env);
    const tag = await emailTag(email.value, secret);

    if (user?.status === 'SUSPENDED') {
      log('access_request_code', { requestId: c.get('requestId'), emailTag: tag, outcome: 'suppressed' });
    } else if (user || isFounderEmail) {
      log('access_request_code', { requestId: c.get('requestId'), emailTag: tag, outcome: 'member_notice' });
      await afterResponse(c, () =>
        sendEmail(
          apiKey,
          email.value,
          'About your Mentorship Platform access request',
          'Someone asked to request access to the Mentorship Platform with this email address, but it already has an account.\n' +
            'Just sign in with this address (Continue with Google, or a one-time sign-in code). If this was not you, ignore this email.' +
            (appUrl ? `\n\n${appUrl}` : ''),
          from,
          apiUrl,
        ),
      );
    } else {
      const code = generateOtp();
      await db
        .insert(schema.authChallenges)
        .values({
          id: generateId('otp'),
          email: email.value,
          codeHash: await hashWithPepper(code, codeContext(email.value), c.env.OTP_PEPPER),
          expiresAt: new Date(Date.now() + CODE_TTL_SECONDS * 1000).toISOString(),
          purpose: 'ACCESS_REQUEST',
        })
        .run();
      log('access_request_code', { requestId: c.get('requestId'), emailTag: tag, outcome: 'code' });
      await afterResponse(c, () =>
        sendEmail(
          apiKey,
          email.value,
          'Confirm your email to request access',
          `Your access request code is: ${code}\n\nEnter it on the sign-in page to confirm this email address. ` +
            'It expires in 10 minutes and cannot be used to sign in. If you did not ask for it, ignore this email.',
          from,
          apiUrl,
        ),
      );
    }
    return ok(c, { sent: true, expiresInSeconds: CODE_TTL_SECONDS });
  });

  app.post('/verify', async (c) => {
    const body = await readSmallJson(c);
    const email = validateEmailAddress(body.email);
    const code = String(body.code ?? '').trim();
    if (!email.ok || !/^\d{6}$/.test(code))
      throw new AppError('VALIDATION_ERROR', 'Enter a valid email and 6-digit code.');
    const db = getDb(c.env.DB);
    const isAccess = and(
      eq(schema.authChallenges.email, email.value),
      eq(schema.authChallenges.purpose, 'ACCESS_REQUEST'),
      isNull(schema.authChallenges.consumedAt),
    );
    const challenge = await db
      .select()
      .from(schema.authChallenges)
      .where(isAccess)
      .orderBy(desc(schema.authChallenges.createdAt))
      .limit(1)
      .get();
    if (!challenge) throw new AppError('UNAUTHORIZED', 'Verification code is invalid or expired.');
    if (Date.parse(challenge.expiresAt) < Date.now())
      throw new AppError('UNAUTHORIZED', 'Verification code has expired.');
    const reserved = await db
      .update(schema.authChallenges)
      .set({ attempts: sql`${schema.authChallenges.attempts} + 1` })
      .where(
        and(
          eq(schema.authChallenges.id, challenge.id),
          sql`${schema.authChallenges.attempts} < ${CODE_MAX_ATTEMPTS}`,
          isNull(schema.authChallenges.consumedAt),
        ),
      )
      .run();
    if (!changes(reserved)) throw new AppError('RATE_LIMITED', 'Too many invalid attempts. Request a new code.');
    const expected = await hashWithPepper(code, codeContext(email.value), c.env.OTP_PEPPER);
    if (!timingSafeEqual(expected, challenge.codeHash))
      throw new AppError('UNAUTHORIZED', 'Incorrect verification code.');
    const consumedAt = new Date().toISOString();
    const consumed = await db
      .update(schema.authChallenges)
      .set({ consumedAt })
      .where(and(eq(schema.authChallenges.id, challenge.id), isNull(schema.authChallenges.consumedAt)))
      .run();
    if (!changes(consumed)) throw new AppError('UNAUTHORIZED', 'Verification code is invalid or expired.');
    await db.update(schema.authChallenges).set({ consumedAt }).where(isAccess).run();

    const proof: AccessProof = { e: email.value, n: '', s: 'EMAIL_CODE', t: Date.now() };
    c.header('Set-Cookie', proofCookie(await sealProof(proof, c.env.SESSION_SECRET)), { append: true });
    c.header('Cache-Control', 'no-store');
    return ok(c, await statusFor(db, c.env, proof));
  });

  app.post('/', async (c) => {
    const body = await readSmallJson(c);
    const db = getDb(c.env.DB);
    const secret = c.env.SESSION_SECRET;
    const proof = await openProof(getCookie(c, ACCESS_PROOF_COOKIE), c.env.SESSION_SECRET);
    if (!proof) {
      throw new AppError(
        'UNAUTHORIZED',
        'Your email confirmation expired. Confirm your email again to send a request.',
      );
    }
    const tag = await emailTag(proof.e, secret);
    const requestId = c.get('requestId');

    // Cheap bot filters. A filled honeypot gets a normal-looking answer and nothing is stored.
    if (typeof body.website === 'string' && body.website.trim() !== '') {
      log('access_request_rejected', { requestId, emailTag: tag, reason: 'honeypot' });
      const status = await statusFor(db, c.env, proof);
      return ok(c, { ...status, state: status.state === 'FORM' ? 'PENDING' : status.state });
    }
    if (Date.now() - proof.t < MIN_FILL_SECONDS * 1000) {
      log('access_request_rejected', { requestId, emailTag: tag, reason: 'too_fast' });
      throw new AppError('VALIDATION_ERROR', 'That was quick! Please check your details, then send the request again.');
    }
    if (body.consent !== true) throw new AppError('VALIDATION_ERROR', 'Please confirm the consent checkbox.');
    if (body.requestedRole !== undefined && body.requestedRole !== 'CANDIDATE') {
      throw new AppError('VALIDATION_ERROR', 'You can request candidate access. Administrators assign staff roles.');
    }
    const name = validatePersonName(body.fullName, 'Full name');
    if (!name.ok) throw new AppError('VALIDATION_ERROR', name.message);
    const message = sanitizePlainText(body.message ?? '', Number.POSITIVE_INFINITY);
    if (charCount(message) > ACCESS_MESSAGE_MAX) {
      throw new AppError('VALIDATION_ERROR', `Keep the message under ${ACCESS_MESSAGE_MAX} characters.`);
    }

    const ip = clientKey(c);
    if (!(await verifyTurnstile(c.env, body.turnstileToken, ip))) {
      log('access_request_rejected', { requestId, emailTag: tag, reason: 'turnstile' });
      throw new AppError('VALIDATION_ERROR', 'The bot check did not pass. Please try again.');
    }

    const [emailKey, ipKey] = await Promise.all([
      keyHash('SUBMIT_EMAIL', proof.e, secret),
      keyHash('SUBMIT_IP', ip, secret),
    ]);
    const [perEmail, perIp] = await Promise.all([
      countAttempts(db, 'SUBMIT_EMAIL', emailKey, DAY_MS),
      countAttempts(db, 'SUBMIT_IP', ipKey, HOUR_MS),
    ]);
    if (perEmail >= SUBMITS_PER_EMAIL_PER_DAY || perIp >= SUBMITS_PER_IP_PER_HOUR) {
      log('access_request_rejected', { requestId, emailTag: tag, reason: 'rate_limited' });
      throw new AppError('RATE_LIMITED', 'Too many requests from you today. Please try again later.');
    }

    const status = await statusFor(db, c.env, proof);
    // Registered (including suspended), open sign-up, recent denial or a full queue: nothing is stored.
    if (status.state !== 'FORM' && status.state !== 'PENDING') return ok(c, status);
    await recordAttempts(db, [
      { kind: 'SUBMIT_EMAIL', hash: emailKey },
      { kind: 'SUBMIT_IP', hash: ipKey },
    ]);

    const now = new Date().toISOString();
    const ipHash = await keyHash('IP', ip, secret);
    let pending = await findPending(db, proof.e);
    if (!pending) {
      if ((await pendingCount(db)) >= MAX_PENDING_REQUESTS) return ok(c, { ...status, state: 'CLOSED' });
      const id = generateId('acr');
      const inserted = await db
        .insert(schema.accessRequests)
        .values({
          id,
          email: proof.e,
          fullName: name.value,
          message,
          source: proof.s,
          status: 'PENDING',
          requestedRole: 'CANDIDATE',
          ipHash,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .run();
      if (changes(inserted)) {
        await appendAudit(db, null, 'request.submitted', 'access_request', id, `Access request from ${proof.e}`, {
          after: {
            email: proof.e,
            fullName: name.value,
            source: proof.s,
            status: 'PENDING',
            requestedRole: 'CANDIDATE',
          },
        });
        await enqueueNotifications(db, digestItems(await digestRecipients(db)));
        log('access_request_submitted', { requestId, emailTag: tag, source: proof.s, update: false });
        return ok(c, await statusFor(db, c.env, proof), 201);
      }
      pending = await findPending(db, proof.e); // a parallel submit created it first
      if (!pending) throw new AppError('CONFLICT', 'Please try again.');
    }

    await db
      .update(schema.accessRequests)
      .set({
        fullName: name.value,
        message,
        updatedAt: now,
        ipHash,
        submitCount: sql`${schema.accessRequests.submitCount} + 1`,
      })
      .where(and(eq(schema.accessRequests.id, pending.id), eq(schema.accessRequests.status, 'PENDING')))
      .run();
    await appendAudit(
      db,
      null,
      'request.submitted',
      'access_request',
      pending.id,
      `Access request from ${proof.e} updated`,
      {
        before: { fullName: pending.fullName, messageLength: charCount(pending.message) },
        after: { fullName: name.value, messageLength: charCount(message) },
        resubmitted: true,
      },
    );
    log('access_request_submitted', { requestId, emailTag: tag, source: pending.source, update: true });
    return ok(c, await statusFor(db, c.env, proof));
  });

  return app;
}

/** SQLite LIKE pattern for "contains", with %, _ and \ matched literally. */
function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

function readDecision(body: Record<string, unknown>) {
  const note = sanitizePlainText(body.note ?? '', Number.POSITIVE_INFINITY);
  if (charCount(note) > DECISION_NOTE_MAX) {
    throw new AppError('VALIDATION_ERROR', `Keep the note under ${DECISION_NOTE_MAX} characters.`);
  }
  return { note, includeNote: body.includeNote === true };
}

function readRole(raw: unknown): Role {
  if (raw === undefined || raw === null || raw === '') return 'CANDIDATE';
  if (!isRole(raw)) throw new AppError('VALIDATION_ERROR', 'Choose a role.');
  return raw;
}

export function accessRequestAdminRoutes() {
  const app = new Hono<AdminEnv>();

  app.get('/summary', async (c) => {
    authorize(c.get('actor').role, 'users.manage');
    return ok(c, { pending: await pendingCount(getDb(c.env.DB)) });
  });

  app.get('/', async (c) => {
    authorize(c.get('actor').role, 'users.manage');
    const db = getDb(c.env.DB);
    const status = c.req.query('status') || 'PENDING';
    const search = (c.req.query('search') ?? '').normalize('NFC').trim().toLowerCase().slice(0, 100);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(c.req.query('pageSize') || '25', 10) || 25));
    const page = Math.max(1, Number.parseInt(c.req.query('page') || '1', 10) || 1);

    const conditions: SQL[] = [];
    if (status !== 'ALL') {
      if (!(ACCESS_REQUEST_STATUSES as readonly string[]).includes(status)) {
        throw new AppError('VALIDATION_ERROR', 'Unknown status filter.');
      }
      conditions.push(eq(schema.accessRequests.status, status as AccessRequestStatus));
    }
    if (search) {
      const pattern = containsPattern(search);
      conditions.push(
        or(
          sql`${schema.accessRequests.email} LIKE ${pattern} ESCAPE '\\'`,
          sql`LOWER(${schema.accessRequests.fullName}) LIKE ${pattern} ESCAPE '\\'`,
        )!,
      );
    }
    const where = conditions.length ? and(...conditions) : undefined;
    const decider = alias(schema.users, 'decider');
    const [rows, totalRow, grouped] = await Promise.all([
      db
        .select({ req: schema.accessRequests, deciderName: decider.fullName })
        .from(schema.accessRequests)
        .leftJoin(decider, eq(decider.id, schema.accessRequests.decidedBy))
        .where(where)
        .orderBy(desc(schema.accessRequests.createdAt), desc(schema.accessRequests.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize)
        .all(),
      db
        .select({ n: sql<number>`COUNT(*)` })
        .from(schema.accessRequests)
        .where(where)
        .get(),
      db
        .select({ status: schema.accessRequests.status, n: sql<number>`COUNT(*)` })
        .from(schema.accessRequests)
        .groupBy(schema.accessRequests.status)
        .all(),
    ]);
    const counts = Object.fromEntries(ACCESS_REQUEST_STATUSES.map((s) => [s, 0])) as Record<
      AccessRequestStatus,
      number
    >;
    for (const g of grouped) counts[g.status] = g.n;
    return ok(c, {
      items: rows.map((r) => toAccessRequestDTO(r.req, r.deciderName ?? null)),
      total: totalRow?.n ?? 0,
      page,
      pageSize,
      counts,
    });
  });

  app.post('/bulk', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const body = await readJsonObject(c);
    const action = body.action;
    if (action !== 'approve' && action !== 'deny') throw new AppError('VALIDATION_ERROR', 'Choose approve or deny.');
    if (!Array.isArray(body.ids) || body.ids.length === 0)
      throw new AppError('VALIDATION_ERROR', 'Select at least one request.');
    if (body.ids.length > BULK_DECIDE_MAX) {
      throw new AppError('VALIDATION_ERROR', `Decide at most ${BULK_DECIDE_MAX} requests at a time.`);
    }
    const ids = [...new Set(body.ids.filter((x: unknown): x is string => typeof x === 'string' && x.length <= 64))];
    const role = action === 'approve' ? readRole(body.role) : 'CANDIDATE';
    const decision = action === 'deny' ? readDecision(body) : null;
    if (action === 'approve' && role === 'FOUNDER' && actor.role !== 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only a Founder can grant the Founder role.');
    }
    const db = getDb(c.env.DB);
    const results: Array<{ id: string; outcome: BulkDecisionOutcome; message?: string }> = [];
    for (const id of ids) {
      try {
        if (action === 'approve') await approveRequest(db, actor, id, role);
        else await denyRequest(db, actor, id, decision!.note, decision!.includeNote);
        results.push({ id, outcome: action === 'approve' ? 'APPROVED' : 'DENIED' });
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        const outcome: BulkDecisionOutcome =
          err.code === 'NOT_FOUND' ? 'NOT_FOUND' : err.code === 'FORBIDDEN' ? 'FORBIDDEN' : 'CONFLICT';
        results.push({ id, outcome, message: err.message });
      }
    }
    const count = (o: BulkDecisionOutcome) => results.filter((r) => r.outcome === o).length;
    return ok(c, {
      results,
      approved: count('APPROVED'),
      denied: count('DENIED'),
      failed: results.length - count('APPROVED') - count('DENIED'),
    });
  });

  app.post('/:id/approve', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const body = await readJsonObject(c);
    return ok(c, await approveRequest(getDb(c.env.DB), actor, c.req.param('id'), readRole(body.role)));
  });

  app.post('/:id/deny', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const { note, includeNote } = readDecision(await readJsonObject(c));
    return ok(c, await denyRequest(getDb(c.env.DB), actor, c.req.param('id'), note, includeNote));
  });

  return app;
}
