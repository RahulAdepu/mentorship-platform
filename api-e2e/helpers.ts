/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from the wire */
/**
 * Helpers for the API end-to-end suite. Everything talks to the real Worker started by
 * api-e2e/run.ps1 (wrangler dev, local D1) and to the local mail sink (api-e2e/mail-sink.mjs).
 */
import { expect } from 'vitest';

export const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8791';
export const SINK = process.env.E2E_SINK_URL ?? 'http://127.0.0.1:8792';
/** Must equal the Worker's CORS_ORIGIN, or every mutation is rejected by the CSRF check. */
export const ORIGIN = process.env.E2E_ORIGIN ?? BASE;

export type Role = 'FOUNDER' | 'CO_FOUNDER' | 'INTERVIEWER' | 'CANDIDATE';

export interface ApiResponse<T = any> {
  status: number;
  body: { ok: boolean; requestId?: string; data: T; error?: { code: string; message: string } } & Record<string, any>;
  headers: Headers;
}

let ipCounter = 0;
/** Each client gets its own forwarded IP, so the per-IP auth rate limit applies per simulated person. */
function nextIp(): string {
  ipCounter++;
  return `10.77.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

interface RequestOptions {
  /** Override the Origin header; null sends none. */
  origin?: string | null;
  /** Send this exact string as the body (for malformed JSON). */
  rawBody?: string;
  headers?: Record<string, string>;
}

/** A browser-like client: keeps its session cookie, sends Origin, has its own client IP. */
export class Client {
  cookie: string | null = null;
  readonly ip = nextIp();
  user: any = null;

  constructor(readonly label = 'anon') {}

  async req<T = any>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = { 'x-forwarded-for': this.ip, ...opts.headers };
    const origin = opts.origin === undefined ? ORIGIN : opts.origin;
    if (origin) headers.Origin = origin;
    if (this.cookie) headers.Cookie = `session=${this.cookie}`;
    let payload: string | undefined;
    if (opts.rawBody !== undefined) payload = opts.rawBody;
    else if (body !== undefined) payload = JSON.stringify(body);
    if (payload !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(BASE + path, { method, headers, body: payload, redirect: 'manual' });
    const setCookie = res.headers.get('set-cookie');
    const m = setCookie && /(?:^|,\s*)session=([^;]*)/.exec(setCookie);
    if (m) this.cookie = m[1] ? m[1] : null;
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, body: json, headers: res.headers };
  }

  get<T = any>(path: string, opts?: RequestOptions) {
    return this.req<T>('GET', path, undefined, opts);
  }
  post<T = any>(path: string, body?: unknown, opts?: RequestOptions) {
    return this.req<T>('POST', path, body, opts);
  }
  put<T = any>(path: string, body?: unknown, opts?: RequestOptions) {
    return this.req<T>('PUT', path, body, opts);
  }
  patch<T = any>(path: string, body?: unknown, opts?: RequestOptions) {
    return this.req<T>('PATCH', path, body, opts);
  }
  del<T = any>(path: string, body?: unknown, opts?: RequestOptions) {
    return this.req<T>('DELETE', path, body, opts);
  }
}

/** Assert success and return `data`. */
export function okData<T = any>(res: ApiResponse<T>, status = 200): T {
  if (res.status !== status || !res.body?.ok) {
    throw new Error(`expected ${status} ok, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}

/** Assert a failure with this HTTP status and (optionally) error code. */
export function expectError(res: ApiResponse, status: number, code?: string) {
  if (res.status !== status || res.body?.ok !== false || (code && res.body?.error?.code !== code)) {
    throw new Error(`expected ${status}${code ? ' ' + code : ''}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
}

// ── Mail sink ───────────────────────────────────────────────────────────────

export interface SinkEmail {
  id: string;
  seq: number;
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string | null;
  auth: string | null;
}

/** Fire the Worker's cron trigger (wrangler dev --test-scheduled), as the 5-minute cron would. */
export async function triggerCron(): Promise<void> {
  const res = await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent('*/5 * * * *')}`);
  if (!res.ok) throw new Error(`/__scheduled returned ${res.status}`);
}

/** Poll the sink until `match` finds at least `count` emails to `address`. */
export async function waitForEmails(
  address: string,
  match: (m: SinkEmail) => boolean,
  count = 1,
  timeoutMs = 10_000,
): Promise<SinkEmail[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = (await emailsTo(address)).filter(match);
    if (found.length >= count || Date.now() > deadline) return found;
    await new Promise((r) => setTimeout(r, 200));
  }
}

export async function emailsTo(address?: string): Promise<SinkEmail[]> {
  const url = address ? `${SINK}/emails?to=${encodeURIComponent(address)}` : `${SINK}/emails`;
  return (await (await fetch(url)).json()) as SinkEmail[];
}

export async function setSinkFailure(address: string, fail: boolean) {
  await fetch(`${SINK}/control/fail`, { method: 'POST', body: JSON.stringify({ email: address, fail }) });
}

/** The code from the newest OTP email to `address` that arrived after `afterSeq`. */
export async function waitForOtp(address: string, afterSeq = 0, timeoutMs = 5000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const mails = (await emailsTo(address)).filter((e) => e.seq > afterSeq && /verification code/i.test(e.subject));
    const last = mails[mails.length - 1];
    const code = last && /\b(\d{6})\b/.exec(last.text)?.[1];
    if (code) return code;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no OTP email for ${address}`);
}

export async function lastSeq(address?: string): Promise<number> {
  const mails = await emailsTo(address);
  return mails.length ? mails[mails.length - 1]!.seq : 0;
}

/** Full sign-in through the mail sink. Returns a client holding the session cookie. */
export async function signIn(email: string, timezone = 'Asia/Kolkata'): Promise<Client> {
  const client = new Client(email);
  const before = await lastSeq(email);
  okData(await client.post('/auth/request-otp', { email }));
  const code = await waitForOtp(email, before);
  const session = okData(await client.post('/auth/verify-otp', { email, code, timezone }));
  if (!client.cookie) throw new Error(`no session cookie for ${email}`);
  client.user = session.user;
  // Candidates choose a username before booking (docs/USERNAMES.md): one from the email's local part.
  if (session.user?.role === 'CANDIDATE' && !session.user.username) {
    client.user = okData(await client.put('/api/me/username', { username: usernameFor(email) }));
  }
  return client;
}

/** A valid username from an address: letters, digits and _, starting with a letter, at most 15 (docs/USERNAMES.md). */
function usernameFor(email: string): string {
  const base = email.split('@')[0]!.replace(/[^A-Za-z0-9_]/g, '_');
  return (/^[A-Za-z]/.test(base) ? base : `u${base}`).slice(0, 15).padEnd(3, '_');
}

// ── Local D1 (simulating the passage of time) ───────────────────────────────

let dbId: string | null = null;

/**
 * Run SQL on the Worker's local D1 through wrangler's local explorer API (dev server only).
 * Used solely to move a slot's start time into the past, so attendance/scoring can be tested
 * without waiting for a real Saturday.
 */
export async function localSql(sqlText: string): Promise<any[][]> {
  if (!dbId) {
    const list = (await (await fetch(`${BASE}/cdn-cgi/local/explorer/api/d1/database`)).json()) as any;
    dbId = list.result?.[0]?.uuid;
    if (!dbId) throw new Error('local explorer D1 API not available');
  }
  const res = await fetch(`${BASE}/cdn-cgi/local/explorer/api/d1/database/${dbId}/raw`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql: sqlText }),
  });
  const json = (await res.json()) as any;
  if (!json.success) throw new Error(`local SQL failed: ${JSON.stringify(json.errors)}`);
  return json.result?.[0]?.results?.rows ?? [];
}

// ── Dates ───────────────────────────────────────────────────────────────────

/** Today's date in IST as YYYY-MM-DD. */
export function todayIst(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

function addDays(dateIst: string, days: number): string {
  const d = new Date(`${dateIst}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The n-th Saturday strictly after today (IST); n = 0 gives the most recent past Saturday. */
export function saturday(n: number): string {
  const today = todayIst();
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  const ahead = (6 - dow + 7) % 7 || 7; // days to the next Saturday, never today
  return addDays(today, ahead + (n - 1) * 7);
}

export function nonSaturday(): string {
  return addDays(saturday(2), 1);
}

// ── Shapes (src/types/domain.ts) ────────────────────────────────────────────

type FieldType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'string|null' | 'number|null' | 'any';
export type Shape = Record<string, FieldType>;

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

/** Every listed field is present with the right type. */
export function expectShape(obj: unknown, shape: Shape, name: string) {
  expect(obj, `${name} should be an object`).toBeTypeOf('object');
  const o = obj as Record<string, unknown>;
  for (const [key, type] of Object.entries(shape)) {
    expect(Object.prototype.hasOwnProperty.call(o, key), `${name}.${key} missing in ${JSON.stringify(o)}`).toBe(true);
    if (type === 'any') continue;
    const allowed = type.split('|');
    expect(allowed, `${name}.${key} has type ${typeOf(o[key])}`).toContain(typeOf(o[key]));
  }
}

export const SHAPES = {
  user: {
    id: 'string',
    email: 'string',
    fullName: 'string',
    role: 'string',
    emailVerified: 'boolean',
    status: 'string',
    timezone: 'string',
    timezoneSource: 'string',
    lastLoginAt: 'string|null',
  },
  session: { token: 'string', expiresAt: 'string', user: 'object' },
  health: { status: 'string', mode: 'string', environment: 'string', timestampUtc: 'string' },
  settings: {
    bookingsOpen: 'boolean',
    registrationMode: 'string',
    defaultDurationMin: 'number',
    bufferMinutes: 'number',
    windowStartHourIst: 'number',
    windowEndHourIst: 'number',
    cancelCutoffHours: 'number',
    bookingDeadlineHours: 'number',
    maxActiveBookingsPerCandidate: 'number',
    defaultCapacityPerSlot: 'number',
    defaultBreaks: 'array',
    defaultRubric: 'array',
  },
  slot: {
    id: 'string',
    dateIst: 'string',
    startUtc: 'string',
    endUtc: 'string',
    durationMin: 'number',
    bufferMin: 'number',
    capacity: 'number',
    bookedCount: 'number',
    availableSeats: 'number',
    slotType: 'string',
    label: 'string',
    status: 'string',
    bookingDeadlineUtc: 'string',
  },
  booking: {
    id: 'string',
    slotId: 'string',
    slotDateIst: 'string',
    slotStartUtc: 'string',
    slotEndUtc: 'string',
    slotDurationMin: 'number',
    slotLabel: 'string',
    candidateId: 'string',
    status: 'string',
    attendance: 'string',
    topicNote: 'string',
    cancelReason: 'string',
    calendarSyncStatus: 'string',
    rescheduledFromId: 'string|null',
    createdAt: 'string',
    updatedAt: 'string',
  },
  bookingIdentity: {
    candidateName: 'string',
    candidateEmail: 'string',
    interviewerId: 'string|null',
    interviewerName: 'string|null',
  },
  waitlist: {
    id: 'string',
    candidateId: 'string',
    targetDateIst: 'string',
    preferredSlotId: 'string|null',
    preferredSlotLabel: 'string|null',
    status: 'string',
    position: 'number',
    offerExpiresAt: 'string|null',
    createdAt: 'string',
  },
  switchRequest: {
    id: 'string',
    requesterBookingId: 'string',
    requesterId: 'string',
    currentSlotLabel: 'string',
    targetSlotId: 'string|null',
    targetSlotLabel: 'string|null',
    currentSlotStartUtc: 'string|null',
    currentSlotEndUtc: 'string|null',
    targetSlotStartUtc: 'string|null',
    targetSlotEndUtc: 'string|null',
    kind: 'string',
    reason: 'string',
    status: 'string',
    reviewNote: 'string',
    createdAt: 'string',
  },
  evaluation: {
    id: 'string',
    bookingId: 'string',
    candidateName: 'string',
    slotDateIst: 'string',
    slotLabel: 'string',
    interviewerId: 'string',
    interviewerName: 'string',
    criteriaScores: 'array',
    overallScore: 'number',
    outcome: 'string',
    privateNotes: 'string',
    candidateFeedback: 'string',
    isPublished: 'boolean',
    publishedAt: 'string|null',
    updatedAt: 'string',
  },
  publishedEvaluation: {
    id: 'string',
    bookingId: 'string',
    slotDateIst: 'string',
    slotLabel: 'string',
    criteriaScores: 'array',
    overallScore: 'number',
    outcome: 'string',
    candidateFeedback: 'string',
    publishedAt: 'string',
  },
  changeRequest: {
    id: 'string',
    title: 'string',
    description: 'string',
    category: 'string',
    priority: 'string',
    status: 'string',
    requestedByName: 'string',
    assignedTo: 'string|null',
    assignedToName: 'string|null',
    devNotes: 'string',
    qaNotes: 'string',
    createdAt: 'string',
    updatedAt: 'string',
  },
  demo: {
    id: 'string',
    title: 'string',
    presenterId: 'string',
    presenterName: 'string',
    startUtc: 'string',
    endUtc: 'string',
    meetingLink: 'string',
    attendeeIds: 'array',
    attendeeNames: 'array',
    status: 'string',
    summaryNotes: 'string',
    calendarSyncStatus: 'string',
  },
  notification: {
    id: 'string',
    channel: 'string',
    recipientEmail: 'string',
    template: 'string',
    status: 'string',
    attempts: 'number',
    lastError: 'string',
    nextRetryAt: 'string|null',
    sentAt: 'string|null',
    createdAt: 'string',
  },
  audit: {
    id: 'string',
    timestampUtc: 'string',
    actorId: 'string|null',
    actorRole: 'string|null',
    action: 'string',
    entityType: 'string',
    entityId: 'string',
    summary: 'string',
  },
  report: {
    fromDateIst: 'string',
    toDateIst: 'string',
    totalBookings: 'number',
    bookingsByStatus: 'object',
    attendance: 'object',
    outcomes: 'object',
    seatsOffered: 'number',
    seatsBooked: 'number',
    averageScore: 'number|null',
    interviewers: 'array',
  },
  export: { filename: 'string', headers: 'array', rows: 'array' },
} satisfies Record<string, Shape>;
