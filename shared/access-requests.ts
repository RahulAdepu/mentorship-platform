// Access requests: limits, types and the message rule shared by the Worker API (authoritative) and the
// web app (instant feedback). Flow, security measures and how to change the limits:
// docs/ACCESS_REQUESTS.md.
import type { Role } from './types';

/** How long the signed "verified email, may request access" cookie lasts. */
export const ACCESS_PROOF_TTL_SECONDS = 15 * 60;
/** Optional message from the requester, in characters (code points). */
export const ACCESS_MESSAGE_MAX = 500;
/** Admin's decision note, in characters. */
export const DECISION_NOTE_MAX = 500;
/** Submissions (new or updated) per email per 24 hours. */
export const SUBMITS_PER_EMAIL_PER_DAY = 3;
/** Submissions per client address per hour. */
export const SUBMITS_PER_IP_PER_HOUR = 10;
/** Request-code emails per client address per hour (on top of the shared 3-per-5-minutes per email cap). */
export const CODES_PER_IP_PER_HOUR = 10;
/** Request-code emails per email per 24 hours. */
export const CODES_PER_EMAIL_PER_DAY = 6;
/** No new requests are accepted while this many are PENDING (the queue is "full"). */
export const MAX_PENDING_REQUESTS = 200;
/** After a denial, the same email can ask again only after this many days. */
export const DENIAL_COOLDOWN_DAYS = 30;
/** A request submitted faster than this after the email was verified is treated as a bot. */
export const MIN_FILL_SECONDS = 3;
/** Retention (daily job): PENDING older than this become EXPIRED. */
export const PENDING_EXPIRY_DAYS = 30;
/** Retention (daily job): decided requests older than this are deleted. */
export const DECIDED_RETENTION_DAYS = 180;
/** Retention (daily job): anti-abuse counter rows older than this are deleted. */
export const ATTEMPTS_RETENTION_DAYS = 2;
/** Largest request body the public endpoints read. */
export const ACCESS_BODY_MAX_BYTES = 8 * 1024;
/** Bulk approve/deny at most this many requests at once. */
export const BULK_DECIDE_MAX = 50;

export type AccessRequestSource = 'GOOGLE' | 'EMAIL_CODE';
export type AccessRequestStatus = 'PENDING' | 'APPROVED' | 'DENIED' | 'WITHDRAWN' | 'EXPIRED';
export const ACCESS_REQUEST_STATUSES: readonly AccessRequestStatus[] = [
  'PENDING',
  'APPROVED',
  'DENIED',
  'WITHDRAWN',
  'EXPIRED',
];

/**
 * What the login page shows to someone asking for access:
 *   NEEDS_VERIFICATION  no verified email yet (start with Google or an email code)
 *   FORM                verified, may submit
 *   PENDING             a request is waiting for review (they may update the message)
 *   DENIED              declined recently; retryAfter says when they can ask again
 *   CLOSED              too many requests are waiting; not accepting new ones right now
 *   REGISTERED          the verified email already has an account: sign in instead
 *   OPEN                self sign-up is on: just sign in
 */
export type AccessRequestState =
  'NEEDS_VERIFICATION' | 'FORM' | 'PENDING' | 'DENIED' | 'CLOSED' | 'REGISTERED' | 'OPEN';

export interface AccessRequestStatusDTO {
  state: AccessRequestState;
  /** The verified email (only ever the requester's own, proven address). */
  email: string | null;
  /** Prefill for the form: the name from Google, or the pending request's name. */
  fullName: string;
  source: AccessRequestSource | null;
  /** The pending request's message (PENDING), so it can be edited. */
  message: string;
  submittedAt: string | null;
  decidedAt: string | null;
  /** Shown only when the admin chose to share it. */
  decisionNote: string | null;
  /** DENIED: when a new request is accepted. */
  retryAfter: string | null;
  /** Cloudflare Turnstile site key when the Worker has TURNSTILE_SECRET + TURNSTILE_SITE_KEY. */
  turnstileSiteKey: string | null;
  minFillSeconds: number;
}

export interface AccessRequestDTO {
  id: string;
  email: string;
  fullName: string;
  message: string;
  source: AccessRequestSource;
  status: AccessRequestStatus;
  requestedRole: Role;
  grantedRole: Role | null;
  userId: string | null;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string;
  noteShared: boolean;
  submitCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AccessRequestPageDTO {
  items: AccessRequestDTO[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<AccessRequestStatus, number>;
}

export type BulkDecisionOutcome = 'APPROVED' | 'DENIED' | 'CONFLICT' | 'NOT_FOUND' | 'FORBIDDEN';

export interface BulkDecisionResultDTO {
  results: Array<{ id: string; outcome: BulkDecisionOutcome; message?: string }>;
  approved: number;
  denied: number;
  failed: number;
}

/** Control characters except line breaks and tabs, then every format char (bidi, zero-width, BOM...). */
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const STRIP = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]|\p{Cf}/gu;

/**
 * Cleans free text from a requester or admin: NFC, control/bidi/zero-width characters removed, line
 * endings normalised, at most two blank lines in a row, trimmed and capped at `max` characters. Plain
 * text: it is always rendered as text, never as HTML.
 */
export function sanitizePlainText(raw: unknown, max = ACCESS_MESSAGE_MAX): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(STRIP, '')
    .replace(/\t/g, ' ')
    .replace(/[ \u00A0]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return Array.from(cleaned).slice(0, max).join('').trim();
}

/** Characters in a value as the limits count them (code points, so an emoji is one). */
export function charCount(value: string): number {
  return Array.from(value).length;
}
