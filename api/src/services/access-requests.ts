/**
 * Access requests (docs/ACCESS_REQUESTS.md): the signed "verified email" proof cookie, the durable
 * anti-abuse counters, the requester's status, the approve/deny decisions (atomic D1 batches), the
 * e-mails they queue and the daily retention step.
 */
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import type { Context } from 'hono';
import type { ActorInfo, Env } from '../env';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';
import { AppError } from '../lib/errors';
import { generateId, hashToken, timingSafeEqual } from '../lib/crypto';
import { base64url } from './oauth-google';
import { auditSeverityOf } from '../../../shared/audit-severity';
import type { Role } from '../../../shared/types';
import {
  ACCESS_BODY_MAX_BYTES,
  ACCESS_PROOF_TTL_SECONDS,
  ATTEMPTS_RETENTION_DAYS,
  DECIDED_RETENTION_DAYS,
  DENIAL_COOLDOWN_DAYS,
  MAX_PENDING_REQUESTS,
  MIN_FILL_SECONDS,
  PENDING_EXPIRY_DAYS,
  type AccessRequestDTO,
  type AccessRequestSource,
  type AccessRequestStatusDTO,
} from '../../../shared/access-requests';
import { loadSettings } from './settings';
import { findUserByLoginEmail } from './email-aliases';
import { appLink, oneLine, renderEmail, type RenderedEmail } from './email-layout';

const DAY_MS = 24 * 60 * 60 * 1000;

export const ACCESS_PROOF_COOKIE = 'access_proof';

export const ACCESS_TEMPLATES = new Set(['access_request.approved', 'access_request.denied', 'access_request.digest']);

type RequestRow = typeof schema.accessRequests.$inferSelect;

// ---------------------------------------------------------------------------------------------
// Proof cookie: "this browser proved it controls <email>" (Google email_verified, or a request code)

export interface AccessProof {
  /** verified email (canonical) */
  e: string;
  /** name from Google ('' for the email code) */
  n: string;
  /** how it was verified */
  s: AccessRequestSource;
  /** issued at (ms) */
  t: number;
}

function fromBase64url(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}

/** base64url(JSON) + "." + HMAC(SESSION_SECRET), domain-separated from the OAuth flow cookie. */
export async function sealProof(proof: AccessProof, secret: string): Promise<string> {
  const body = base64url(new TextEncoder().encode(JSON.stringify(proof)));
  return `${body}.${await hashToken(`access-proof|${body}`, secret)}`;
}

export async function openProof(
  value: string | undefined,
  secret: string,
  nowMs = Date.now(),
): Promise<AccessProof | null> {
  if (!value || value.length > 2048) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const body = value.slice(0, dot);
  if (!timingSafeEqual(value.slice(dot + 1), await hashToken(`access-proof|${body}`, secret))) return null;
  try {
    const p = JSON.parse(fromBase64url(body)) as Partial<AccessProof>;
    if (typeof p.e !== 'string' || !p.e || typeof p.n !== 'string' || typeof p.t !== 'number') return null;
    if (p.s !== 'GOOGLE' && p.s !== 'EMAIL_CODE') return null;
    if (p.t > nowMs + 60_000 || nowMs - p.t > ACCESS_PROOF_TTL_SECONDS * 1000) return null;
    return p as AccessProof;
  } catch {
    return null;
  }
}

export function proofCookie(value: string, maxAge = ACCESS_PROOF_TTL_SECONDS): string {
  return `${ACCESS_PROOF_COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=${maxAge}`;
}

// ---------------------------------------------------------------------------------------------
// Hashing for counters and logs (no raw emails or IPs stored or logged)

export function keyHash(kind: string, value: string, secret: string): Promise<string> {
  return hashToken(`access-key|${kind}|${value.toLowerCase()}`, secret);
}

/** Short, non-reversible tag for an email in structured logs. */
export async function emailTag(email: string, secret: string): Promise<string> {
  return (await hashToken(`log-email|${email.toLowerCase()}`, secret)).slice(0, 12);
}

export type AttemptKind = 'CODE_EMAIL' | 'CODE_IP' | 'SUBMIT_EMAIL' | 'SUBMIT_IP';

export async function countAttempts(db: DrizzleDb, kind: AttemptKind, hash: string, windowMs: number): Promise<number> {
  const since = new Date(Date.now() - windowMs).toISOString();
  const row = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(schema.accessRequestAttempts)
    .where(
      and(
        eq(schema.accessRequestAttempts.kind, kind),
        eq(schema.accessRequestAttempts.keyHash, hash),
        gt(schema.accessRequestAttempts.createdAt, since),
      ),
    )
    .get();
  return row?.n ?? 0;
}

export async function recordAttempts(db: DrizzleDb, items: Array<{ kind: AttemptKind; hash: string }>): Promise<void> {
  const now = new Date().toISOString();
  const stmts = items.map((i) =>
    db
      .insert(schema.accessRequestAttempts)
      .values({ id: generateId('ara'), kind: i.kind, keyHash: i.hash, createdAt: now }),
  );
  if (stmts.length) await db.batch(stmts as [(typeof stmts)[number], ...typeof stmts]);
}

// ---------------------------------------------------------------------------------------------
// Request bodies

/** Reads a JSON object body of at most ACCESS_BODY_MAX_BYTES (public endpoints). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fields are validated one by one
export async function readSmallJson(c: Context): Promise<Record<string, any>> {
  const declared = Number(c.req.header('content-length') ?? '0');
  if (declared > ACCESS_BODY_MAX_BYTES) throw new AppError('VALIDATION_ERROR', 'Request is too large.', 413);
  const text = await c.req.text();
  if (new TextEncoder().encode(text).length > ACCESS_BODY_MAX_BYTES) {
    throw new AppError('VALIDATION_ERROR', 'Request is too large.', 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AppError('VALIDATION_ERROR', 'Request body is malformed.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('VALIDATION_ERROR', 'Send the request fields as a JSON object.');
  }
  return body as Record<string, unknown>;
}

/** Runs `work` after the response when the runtime allows it (equal response timing), else awaits it. */
export async function afterResponse(c: Context, work: () => Promise<unknown>): Promise<void> {
  const guarded = work().catch((err) =>
    console.error(
      JSON.stringify({ event: 'access_request_deferred_failed', requestId: c.get('requestId'), error: String(err) }),
    ),
  );
  let ctx: ExecutionContext | null = null;
  try {
    ctx = c.executionCtx as ExecutionContext;
  } catch {
    ctx = null; // tests: no execution context
  }
  if (ctx) ctx.waitUntil(guarded);
  else await guarded;
}

// ---------------------------------------------------------------------------------------------
// Turnstile (optional)

export function turnstileSiteKey(env: Pick<Env, 'TURNSTILE_SECRET' | 'TURNSTILE_SITE_KEY'>): string | null {
  return env.TURNSTILE_SECRET?.trim() && env.TURNSTILE_SITE_KEY?.trim() ? env.TURNSTILE_SITE_KEY.trim() : null;
}

/** True when Turnstile is off (no TURNSTILE_SECRET) or Cloudflare accepted the token. */
export async function verifyTurnstile(
  env: Pick<Env, 'TURNSTILE_SECRET'>,
  token: unknown,
  ip: string,
): Promise<boolean> {
  const secret = env.TURNSTILE_SECRET?.trim();
  if (!secret) return true;
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token, ...(ip && ip !== 'unknown' ? { remoteip: ip } : {}) }),
    });
    if (!res.ok) return false;
    return ((await res.json()) as { success?: unknown }).success === true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Requester status

export async function pendingCount(db: DrizzleDb): Promise<number> {
  const row = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(schema.accessRequests)
    .where(eq(schema.accessRequests.status, 'PENDING'))
    .get();
  return row?.n ?? 0;
}

export function findPending(db: DrizzleDb, email: string) {
  return db
    .select()
    .from(schema.accessRequests)
    .where(and(eq(schema.accessRequests.email, email), eq(schema.accessRequests.status, 'PENDING')))
    .get();
}

/** The latest denial still inside the cooldown, if any. */
export function findRecentDenial(db: DrizzleDb, email: string, nowMs = Date.now()) {
  const since = new Date(nowMs - DENIAL_COOLDOWN_DAYS * DAY_MS).toISOString();
  return db
    .select()
    .from(schema.accessRequests)
    .where(
      and(
        eq(schema.accessRequests.email, email),
        eq(schema.accessRequests.status, 'DENIED'),
        gt(schema.accessRequests.decidedAt, since),
      ),
    )
    .orderBy(desc(schema.accessRequests.decidedAt))
    .limit(1)
    .get();
}

export function emptyStatus(env: Pick<Env, 'TURNSTILE_SECRET' | 'TURNSTILE_SITE_KEY'>): AccessRequestStatusDTO {
  return {
    state: 'NEEDS_VERIFICATION',
    email: null,
    fullName: '',
    source: null,
    message: '',
    submittedAt: null,
    decidedAt: null,
    decisionNote: null,
    retryAfter: null,
    turnstileSiteKey: turnstileSiteKey(env),
    minFillSeconds: MIN_FILL_SECONDS,
  };
}

/** What a verified requester sees. Only ever about their own, proven address. */
export async function statusFor(
  db: DrizzleDb,
  env: Pick<Env, 'TURNSTILE_SECRET' | 'TURNSTILE_SITE_KEY'>,
  proof: AccessProof | null,
): Promise<AccessRequestStatusDTO> {
  const base = emptyStatus(env);
  const settings = await loadSettings(db);
  if (settings.registrationMode === 'OPEN_SELF_SIGNUP') return { ...base, state: 'OPEN', email: proof?.e ?? null };
  if (!proof) return base;
  const verified = { ...base, email: proof.e, fullName: proof.n, source: proof.s };

  // An address that is another account's merge alias already signs in (docs/ACCOUNT_MERGE.md).
  const user = await findUserByLoginEmail(db, proof.e);
  if (user) return { ...verified, state: 'REGISTERED' };

  const pending = await findPending(db, proof.e);
  if (pending) {
    return {
      ...verified,
      state: 'PENDING',
      fullName: pending.fullName,
      source: pending.source,
      message: pending.message,
      submittedAt: pending.createdAt,
    };
  }

  const denied = await findRecentDenial(db, proof.e);
  if (denied) {
    return {
      ...verified,
      state: 'DENIED',
      decidedAt: denied.decidedAt,
      decisionNote: denied.noteShared && denied.decisionNote ? denied.decisionNote : null,
      retryAfter: new Date(Date.parse(denied.decidedAt!) + DENIAL_COOLDOWN_DAYS * DAY_MS).toISOString(),
    };
  }

  if ((await pendingCount(db)) >= MAX_PENDING_REQUESTS) return { ...verified, state: 'CLOSED' };
  return { ...verified, state: 'FORM' };
}

// ---------------------------------------------------------------------------------------------
// Admin DTO

export function toAccessRequestDTO(row: RequestRow, decidedByName: string | null = null): AccessRequestDTO {
  return {
    id: row.id,
    email: row.email,
    fullName: row.fullName,
    message: row.message,
    source: row.source,
    status: row.status,
    requestedRole: row.requestedRole,
    grantedRole: row.grantedRole ?? null,
    userId: row.userId ?? null,
    decidedBy: row.decidedBy ?? null,
    decidedByName,
    decidedAt: row.decidedAt ?? null,
    decisionNote: row.decisionNote,
    noteShared: !!row.noteShared,
    submitCount: row.submitCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function loadRequestDTO(db: DrizzleDb, id: string): Promise<AccessRequestDTO | null> {
  const row = await db.select().from(schema.accessRequests).where(eq(schema.accessRequests.id, id)).get();
  if (!row) return null;
  let name: string | null = null;
  if (row.decidedBy) {
    const u = await db
      .select({ fullName: schema.users.fullName })
      .from(schema.users)
      .where(eq(schema.users.id, row.decidedBy))
      .get();
    name = u?.fullName ?? null;
  }
  return toAccessRequestDTO(row, name);
}

// ---------------------------------------------------------------------------------------------
// Decisions (approve / deny), each one atomic D1 batch

const STATUS_WORD: Record<string, string> = {
  APPROVED: 'approved',
  DENIED: 'denied',
  WITHDRAWN: 'withdrawn',
  EXPIRED: 'expired',
};

async function alreadyDecided(db: DrizzleDb, id: string): Promise<never> {
  const fresh = await loadRequestDTO(db, id);
  if (!fresh) throw new AppError('NOT_FOUND', 'Access request not found.');
  const by = fresh.decidedByName ? ` by ${fresh.decidedByName}` : '';
  throw new AppError('CONFLICT', `This request was already ${STATUS_WORD[fresh.status] ?? fresh.status}${by}.`);
}

/** Audit insert that only fires when the access request carries this decision id (same batch). */
function conditionalAudit(
  d1: D1Database,
  actor: ActorInfo,
  action: string,
  requestId: string,
  decisionId: string,
  summary: string,
  diff: Record<string, unknown>,
  now: string,
) {
  return d1
    .prepare(
      `INSERT INTO audit_logs (id, timestamp_utc, actor_id, actor_role, action, entity_type, entity_id, summary, diff_sanitized, severity)
       SELECT ?1, ?2, ?3, ?4, ?5, 'access_request', ?6, ?7, ?8, ?9
       WHERE EXISTS (SELECT 1 FROM access_requests WHERE id = ?6 AND decision_id = ?10)`,
    )
    .bind(
      generateId('aud'),
      now,
      actor.id,
      actor.role,
      action,
      requestId,
      summary.slice(0, 300),
      JSON.stringify(diff),
      auditSeverityOf(action),
      decisionId,
    );
}

function conditionalNotice(
  d1: D1Database,
  template: string,
  email: string,
  requestId: string,
  decisionId: string,
  now: string,
) {
  return d1
    .prepare(
      `INSERT OR IGNORE INTO notifications (id, event_key, channel, recipient_email, template, payload, status, attempts, last_error, created_at, updated_at)
       SELECT ?1, ?2, 'EMAIL', ?3, ?4, ?5, 'PENDING', 0, '', ?6, ?6
       WHERE EXISTS (SELECT 1 FROM access_requests WHERE id = ?7 AND decision_id = ?8)`,
    )
    .bind(
      generateId('ntf'),
      `${template}|${requestId}|${decisionId}`,
      email,
      template,
      JSON.stringify({ entityId: requestId }),
      now,
      requestId,
      decisionId,
    );
}

const changesOf = (r: D1Result | undefined) => r?.meta?.changes ?? 0;

/** Closes a request whose email got an account meanwhile (approve found an existing user). */
async function closeAsRegistered(db: DrizzleDb, actor: ActorInfo, req: RequestRow, userId: string): Promise<void> {
  const now = new Date().toISOString();
  const decisionId = generateId('dec');
  await db.$client.batch([
    db.$client
      .prepare(
        `UPDATE access_requests SET status = 'APPROVED', user_id = ?1, decided_by = ?2, decided_at = ?3, updated_at = ?3,
           decision_note = 'The email already had an account; no new account was created.', decision_id = ?4
         WHERE id = ?5 AND status = 'PENDING'`,
      )
      .bind(userId, actor.id, now, decisionId, req.id),
    conditionalAudit(
      db.$client,
      actor,
      'request.approved',
      req.id,
      decisionId,
      `Closed the access request from ${req.email}: the email already has an account`,
      { before: { status: 'PENDING' }, after: { status: 'APPROVED', existingUserId: userId } },
      now,
    ),
  ]);
}

export function assertCanGrant(actor: ActorInfo, role: Role): void {
  if (role === 'FOUNDER' && actor.role !== 'FOUNDER') {
    throw new AppError('FORBIDDEN', 'Only a Founder can grant the Founder role.');
  }
}

/** Approve: create the INVITED account, mark the request, audit and queue the email in one batch. */
export async function approveRequest(
  db: DrizzleDb,
  actor: ActorInfo,
  id: string,
  role: Role,
): Promise<AccessRequestDTO> {
  assertCanGrant(actor, role);
  const req = await db.select().from(schema.accessRequests).where(eq(schema.accessRequests.id, id)).get();
  if (!req) throw new AppError('NOT_FOUND', 'Access request not found.');
  if (req.status !== 'PENDING') await alreadyDecided(db, id);

  const existing = await findUserByLoginEmail(db, req.email); // includes merge aliases
  if (existing) {
    await closeAsRegistered(db, actor, req, existing.id);
    throw new AppError('CONFLICT', `${req.email} already has an account, so the request was closed.`);
  }

  const now = new Date().toISOString();
  const userId = generateId('usr');
  const decisionId = generateId('dec');
  const d1 = db.$client;
  let results: D1Result[];
  try {
    results = await d1.batch([
      // The account exists only if the request is still PENDING when the batch runs.
      d1
        .prepare(
          `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
           SELECT ?1, email, full_name, ?2, 1, 'INVITED', 'Asia/Kolkata', ?3, ?3
           FROM access_requests WHERE id = ?4 AND status = 'PENDING'`,
        )
        .bind(userId, role, now, id),
      d1
        .prepare(
          `UPDATE access_requests SET status = 'APPROVED', granted_role = ?1, user_id = ?2, decided_by = ?3,
             decided_at = ?4, updated_at = ?4, decision_id = ?5
           WHERE id = ?6 AND status = 'PENDING' AND EXISTS (SELECT 1 FROM users WHERE id = ?2)`,
        )
        .bind(role, userId, actor.id, now, decisionId, id),
      conditionalAudit(
        d1,
        actor,
        'request.approved',
        id,
        decisionId,
        `Approved the access request from ${req.email} as ${role}`,
        {
          before: { status: 'PENDING', requestedRole: req.requestedRole },
          after: { status: 'APPROVED', grantedRole: role, userId, userStatus: 'INVITED' },
        },
        now,
      ),
      conditionalNotice(d1, 'access_request.approved', req.email, id, decisionId, now),
    ]);
  } catch (err) {
    // UNIQUE(users.email) or EMAIL_IS_ALIAS (0012): someone invited or registered this address a moment ago.
    const raced = await findUserByLoginEmail(db, req.email);
    if (raced) {
      await closeAsRegistered(db, actor, req, raced.id);
      throw new AppError('CONFLICT', `${req.email} already has an account, so the request was closed.`);
    }
    throw err;
  }
  if (changesOf(results[1]) !== 1) await alreadyDecided(db, id);
  return (await loadRequestDTO(db, id))!;
}

/** Deny: mark the request, audit and queue the polite email in one batch. */
export async function denyRequest(
  db: DrizzleDb,
  actor: ActorInfo,
  id: string,
  note: string,
  includeNote: boolean,
): Promise<AccessRequestDTO> {
  const req = await db.select().from(schema.accessRequests).where(eq(schema.accessRequests.id, id)).get();
  if (!req) throw new AppError('NOT_FOUND', 'Access request not found.');
  if (req.status !== 'PENDING') await alreadyDecided(db, id);

  const now = new Date().toISOString();
  const decisionId = generateId('dec');
  const shared = includeNote && !!note;
  const d1 = db.$client;
  const results = await d1.batch([
    d1
      .prepare(
        `UPDATE access_requests SET status = 'DENIED', decided_by = ?1, decided_at = ?2, updated_at = ?2,
           decision_note = ?3, note_shared = ?4, decision_id = ?5
         WHERE id = ?6 AND status = 'PENDING'`,
      )
      .bind(actor.id, now, note, shared ? 1 : 0, decisionId, id),
    conditionalAudit(
      d1,
      actor,
      'request.denied',
      id,
      decisionId,
      `Denied the access request from ${req.email}`,
      { before: { status: 'PENDING' }, after: { status: 'DENIED', noteShared: shared, hasNote: !!note } },
      now,
    ),
    conditionalNotice(d1, 'access_request.denied', req.email, id, decisionId, now),
  ]);
  if (changesOf(results[0]) !== 1) await alreadyDecided(db, id);
  return (await loadRequestDTO(db, id))!;
}

// ---------------------------------------------------------------------------------------------
// E-mails (rendered at send time from the current row)

type Rendered = { skip: string } | { subject: string; text: string; html: string };

function formatUtcDate(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(iso),
  );
}

const SIGN_OFF = 'Rooting for you,\nThe Mentorship Platform team';

/** Hourly founder digest: how many requests are waiting, with a link to the review page. */
export function renderDigestEmail(n: number, appUrl: string | null): RenderedEmail {
  const waiting = n === 1 ? 'One person is' : `${n} people are`;
  return renderEmail({
    subject: `${n} access request${n === 1 ? '' : 's'} waiting for review`,
    preheader: `${waiting} waiting for a yes or no.`,
    heading: n === 1 ? 'One request needs you' : `${n} requests need you`,
    intro: [
      `${waiting} waiting for access to the Mentorship Platform. A quick review keeps the line moving.`,
      'Review them under Access requests in the admin portal.',
    ],
    cta: { label: 'Review the requests', url: appLink(appUrl, '/#/admin/requests') },
    reason: 'You are getting this digest because you are a Founder or Co-Founder on the Mentorship Platform.',
  });
}

export function renderApprovedEmail(name: string | null, appUrl: string | null): RenderedEmail {
  return renderEmail({
    subject: "You're in! Your access to the Mentorship Platform was approved",
    preheader: 'An administrator approved your request. Sign in to get started.',
    heading: "You're in 🎉",
    greeting: name ? `Hi ${oneLine(name, 120)},` : undefined,
    intro: [
      'Good news: an administrator approved your request.',
      'Sign in with this email address (Continue with Google, or a one-time code sent to this address) and take a look around.',
    ],
    cta: { label: 'Sign in', url: appLink(appUrl) },
    outro: [SIGN_OFF],
    reason: 'You are getting this email because you asked for access to the Mentorship Platform.',
  });
}

export function renderDeniedEmail(row: typeof schema.accessRequests.$inferSelect | undefined): RenderedEmail {
  const shared = row && row.noteShared && row.decisionNote ? row.decisionNote : '';
  const retry =
    row?.decidedAt && DENIAL_COOLDOWN_DAYS > 0
      ? `You can send a new request after ${formatUtcDate(new Date(Date.parse(row.decidedAt) + DENIAL_COOLDOWN_DAYS * DAY_MS).toISOString())}.`
      : '';
  return renderEmail({
    subject: 'An update on your request to join the Mentorship Platform',
    preheader: 'We reviewed your request. Here is where it landed.',
    heading: 'About your request',
    greeting: row ? `Hi ${oneLine(row.fullName, 120)},` : undefined,
    intro: [
      'Thank you for your interest. After review, an administrator could not approve your request for access at this time.',
      ...(shared ? ['Note from the administrator:'] : []),
    ],
    // The note is shown in a callout; its text is plain in the text part, right after the intro line.
    note: shared || undefined,
    outro: [...(retry ? [retry] : []), SIGN_OFF],
    reason: 'You are getting this email because you asked for access to the Mentorship Platform.',
  });
}

export async function renderAccessRequestEmail(
  db: DrizzleDb,
  template: string,
  entityId: unknown,
  appUrl: string | null,
): Promise<Rendered> {
  if (template === 'access_request.digest') {
    const n = await pendingCount(db);
    if (n === 0) return { skip: 'no pending access requests' };
    return renderDigestEmail(n, appUrl);
  }
  const row =
    typeof entityId === 'string'
      ? await db.select().from(schema.accessRequests).where(eq(schema.accessRequests.id, entityId)).get()
      : undefined;
  if (template === 'access_request.approved') return renderApprovedEmail(row?.fullName ?? null, appUrl);
  return renderDeniedEmail(row); // access_request.denied
}

/** Admins who get the hourly digest: active Founders and Co-Founders. */
export async function digestRecipients(db: DrizzleDb): Promise<string[]> {
  const rows = await db
    .select({ email: schema.users.email })
    .from(schema.users)
    .where(sql`${schema.users.role} IN ('FOUNDER', 'CO_FOUNDER') AND ${schema.users.status} = 'ACTIVE'`)
    .all();
  return rows.map((r) => r.email);
}

/** One digest per admin per UTC hour (the event key dedupes the rest). */
export function digestItems(emails: string[], now = new Date()) {
  const hour = now.toISOString().slice(0, 13);
  return emails.map((email) => ({
    channel: 'EMAIL' as const,
    template: 'access_request.digest',
    entityId: `digest-${hour}`,
    email,
    eventKey: `access_request.digest|${hour}|${email}`,
  }));
}

// ---------------------------------------------------------------------------------------------
// Retention (daily)

export interface AccessRetentionResult {
  expired: number;
  deletedRequests: number;
  deletedAttempts: number;
}

export async function runAccessRequestRetention(
  db: DrizzleDb,
  now = new Date(),
  batchSize = 500,
): Promise<AccessRetentionResult> {
  const iso = now.toISOString();
  const expireBefore = new Date(now.getTime() - PENDING_EXPIRY_DAYS * DAY_MS).toISOString();
  const deleteBefore = new Date(now.getTime() - DECIDED_RETENTION_DAYS * DAY_MS).toISOString();
  const attemptsBefore = new Date(now.getTime() - ATTEMPTS_RETENTION_DAYS * DAY_MS).toISOString();
  const d1 = db.$client;
  const [expired, deletedRequests, deletedAttempts] = await d1.batch([
    d1
      .prepare(
        `UPDATE access_requests SET status = 'EXPIRED', decided_at = ?1, updated_at = ?1
         WHERE status = 'PENDING' AND created_at < ?2`,
      )
      .bind(iso, expireBefore),
    d1
      .prepare(
        `DELETE FROM access_requests WHERE rowid IN (SELECT rowid FROM access_requests
           WHERE status != 'PENDING' AND COALESCE(decided_at, updated_at) < ?1 LIMIT ?2)`,
      )
      .bind(deleteBefore, batchSize),
    d1
      .prepare(
        `DELETE FROM access_request_attempts WHERE rowid IN (SELECT rowid FROM access_request_attempts
           WHERE created_at < ?1 LIMIT ?2)`,
      )
      .bind(attemptsBefore, batchSize * 10),
  ]);
  return {
    expired: changesOf(expired),
    deletedRequests: changesOf(deletedRequests),
    deletedAttempts: changesOf(deletedAttempts),
  };
}
