import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authedRequest, createTestApp, createTestDb, insertSession, seedTestData, TEST_IDS } from '../test-helpers';
import { getDb } from '../db/drizzle';
import {
  openProof,
  renderAccessRequestEmail,
  runAccessRequestRetention,
  sealProof,
  type AccessProof,
} from '../services/access-requests';
import { MAX_PENDING_REQUESTS, sanitizePlainText } from '../../../shared/access-requests';

const SECRET = 'test-session-secret-at-least-32-chars';
const DAY = 24 * 3600_000;

/** Every email the Worker tried to send (the Resend call is mocked). */
let sent: Array<{ to: string; subject: string; text: string }> = [];
let turnstileOk = true;
vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('turnstile')) return new Response(JSON.stringify({ success: turnstileOk }));
    const body = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; subject?: string; text?: string };
    sent.push({ to: body.to?.[0] ?? '', subject: body.subject ?? '', text: body.text ?? '' });
    return new Response(JSON.stringify({ id: 'mock' }), { status: 200 });
  }),
);

type TestDb = Awaited<ReturnType<typeof createTestDb>>;
let t: TestDb;
let app: ReturnType<typeof createTestApp>;
let founderToken: string;
let ipSeq = 0;

const COFOUNDER_ID = 'usr_cofound0001';

beforeEach(async () => {
  t = await createTestDb();
  app = createTestApp(t.db);
  await seedTestData(t.db);
  const now = new Date().toISOString();
  for (const [id, email, role, status] of [
    [COFOUNDER_ID, 'cofounder@test.com', 'CO_FOUNDER', 'ACTIVE'],
    ['usr_suspend0001', 'suspended@test.com', 'CANDIDATE', 'SUSPENDED'],
  ]) {
    await t.db
      .prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
         VALUES (?, ?, 'Someone', ?, 1, ?, 'Asia/Kolkata', ?, ?)`,
      )
      .bind(id, email, role, status, now, now)
      .run();
  }
  founderToken = await insertSession(t.db, TEST_IDS.FOUNDER_ID, SECRET);
  sent = [];
  turnstileOk = true;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  t.close();
  vi.restoreAllMocks();
});

/** A proof cookie for `email`, issued `ageMs` ago (old enough to pass the minimum fill time by default). */
async function proof(email: string, opts: Partial<AccessProof> & { ageMs?: number } = {}) {
  const value = await sealProof(
    { e: email, n: opts.n ?? '', s: opts.s ?? 'EMAIL_CODE', t: Date.now() - (opts.ageMs ?? 10_000) },
    SECRET,
  );
  return `access_proof=${value}`;
}

function pub(method: string, path: string, body?: unknown, cookie?: string, ip?: string) {
  const headers: Record<string, string> = {
    Origin: 'http://localhost',
    'Content-Type': 'application/json',
    'X-Forwarded-For': ip ?? `10.9.0.${++ipSeq}`,
  };
  if (cookie) headers.Cookie = cookie;
  return app.request(`/auth/access-request${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const validForm = (extra: Record<string, unknown> = {}) => ({
  fullName: 'Nisha Rao',
  message: 'I would like to join the next batch.',
  consent: true,
  website: '',
  ...extra,
});

async function submit(email: string, extra: Record<string, unknown> = {}, ip?: string) {
  return pub('POST', '', validForm(extra), await proof(email), ip);
}

function admin(path: string, token: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  return app.request(
    authedRequest(`/api/access-requests${path}`, token, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

async function rowsFor(email: string) {
  return (
    await t.db
      .prepare('SELECT * FROM access_requests WHERE email = ? ORDER BY created_at')
      .bind(email)
      .all<Record<string, unknown>>()
  ).results;
}

async function count(sql: string, ...binds: unknown[]) {
  return (await t.db
    .prepare(sql)
    .bind(...binds)
    .first<{ n: number }>())!.n;
}

async function json(res: Response) {
  return (await res.json()) as { ok: boolean; data: any; error?: { code: string; message: string } }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function pendingId(email: string) {
  const row = await t.db
    .prepare(`SELECT id FROM access_requests WHERE email = ? AND status = 'PENDING'`)
    .bind(email)
    .first<{ id: string }>();
  return row!.id;
}

describe('proof cookie', () => {
  it('round-trips, rejects tampering and expires after 15 minutes', async () => {
    const value = await sealProof({ e: 'a@x.com', n: 'A', s: 'GOOGLE', t: Date.now() }, SECRET);
    expect(await openProof(value, SECRET)).toMatchObject({ e: 'a@x.com', s: 'GOOGLE' });
    expect(await openProof(value, 'another-secret-another-secret-xx')).toBeNull();
    const [body, mac] = value.split('.');
    const forged = btoa(JSON.stringify({ e: 'victim@x.com', n: '', s: 'GOOGLE', t: Date.now() }));
    expect(await openProof(`${forged}.${mac}`, SECRET)).toBeNull();
    expect(await openProof(`${body}.${mac}x`, SECRET)).toBeNull();
    expect(await openProof(value, SECRET, Date.now() + 16 * 60_000)).toBeNull();
  });
});

describe('only verified emails can ask', () => {
  it('status without a verified email asks for verification; submitting without one is 401', async () => {
    const status = await json(await pub('GET', '/status'));
    expect(status.data).toMatchObject({ state: 'NEEDS_VERIFICATION', email: null, minFillSeconds: 3 });
    const res = await pub('POST', '', validForm());
    expect(res.status).toBe(401);
    const forged = await pub('POST', '', validForm(), 'access_proof=eyJlIjoiYUB4LmNvbSJ9.deadbeef');
    expect(forged.status).toBe(401);
    expect(await count('SELECT COUNT(*) AS n FROM access_requests')).toBe(0);
  });

  it('the email code flow: code, verify, proof cookie, form', async () => {
    const codeRes = await json(await pub('POST', '/code', { email: 'New.Person@Example.com' }));
    expect(codeRes.data).toEqual({ sent: true, expiresInSeconds: 600 });
    const mail = sent.find((m) => m.to === 'new.person@example.com')!;
    expect(mail.subject).toBe('Confirm your email to request access');
    const code = /code is: (\d{6})/.exec(mail.text)![1]!;
    const chal = await t.db
      .prepare(`SELECT purpose FROM auth_challenges WHERE email = 'new.person@example.com'`)
      .first<{ purpose: string }>();
    expect(chal!.purpose).toBe('ACCESS_REQUEST');

    const wrong = await pub('POST', '/verify', {
      email: 'new.person@example.com',
      code: code === '000000' ? '111111' : '000000',
    });
    expect(wrong.status).toBe(401);
    const res = await pub('POST', '/verify', { email: 'new.person@example.com', code });
    expect(res.status).toBe(200);
    const cookie = res.headers.get('Set-Cookie')!;
    expect(cookie).toMatch(/access_proof=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=\/auth; Max-Age=900/);
    expect((await json(res)).data).toMatchObject({
      state: 'FORM',
      email: 'new.person@example.com',
      source: 'EMAIL_CODE',
    });
    // The code is single use.
    expect((await pub('POST', '/verify', { email: 'new.person@example.com', code })).status).toBe(401);
  });

  it('code purposes are separate: a request code cannot sign in and a sign-in code cannot verify a request', async () => {
    await pub('POST', '/code', { email: 'stranger@example.com' });
    const code = /code is: (\d{6})/.exec(sent.at(-1)!.text)![1]!;
    const signIn = await app.request('/auth/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ email: 'stranger@example.com', code }),
    });
    expect(signIn.status).toBe(401);
    expect(signIn.headers.get('Set-Cookie') ?? '').not.toMatch(/session=/);

    // A sign-in code for a real member never verifies an access request.
    await app.request('/auth/request-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ email: 'candidate@test.com' }),
    });
    const signInCode = /code is: (\d{6})/.exec(sent.at(-1)!.text)![1]!;
    expect((await pub('POST', '/verify', { email: 'candidate@test.com', code: signInCode })).status).toBe(401);
    // ... and still signs the member in afterwards.
    const ok = await app.request('/auth/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ email: 'candidate@test.com', code: signInCode }),
    });
    expect(ok.status).toBe(200);
  });

  it('the code request is enumeration-safe: same answer for strangers, members, suspended and pending emails', async () => {
    await submit('pending@example.com');
    const bodies = [];
    for (const email of ['nobody@example.com', 'candidate@test.com', 'suspended@test.com', 'pending@example.com']) {
      const res = await pub('POST', '/code', { email });
      bodies.push({ status: res.status, body: (await json(res)).data, cookie: res.headers.get('Set-Cookie') });
    }
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
    // A member gets a "you already have an account" note, a suspended account gets nothing.
    expect(sent.find((m) => m.to === 'candidate@test.com')?.subject).toMatch(/about your mentorship platform access/i);
    expect(sent.find((m) => m.to === 'suspended@test.com')).toBeUndefined();
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM auth_challenges WHERE purpose = 'ACCESS_REQUEST' AND email = 'candidate@test.com'`,
      ),
    ).toBe(0);
  });

  it('limits code emails per address and per client, the same way for every address', async () => {
    for (let i = 0; i < 3; i++) expect((await pub('POST', '/code', { email: 'candidate@test.com' })).status).toBe(200);
    expect((await pub('POST', '/code', { email: 'candidate@test.com' })).status).toBe(429);
    for (let i = 0; i < 3; i++) expect((await pub('POST', '/code', { email: 'nobody@example.com' })).status).toBe(200);
    expect((await pub('POST', '/code', { email: 'nobody@example.com' })).status).toBe(429);

    for (let i = 0; i < 10; i++) {
      expect((await pub('POST', '/code', { email: `p${i}@example.com` }, undefined, '10.1.1.1')).status).toBe(200);
    }
    expect((await pub('POST', '/code', { email: 'p99@example.com' }, undefined, '10.1.1.1')).status).toBe(429);
  });
});

describe('submitting', () => {
  it('creates one PENDING CANDIDATE request, audits it (MEDIUM) and queues one founder digest per hour', async () => {
    const res = await submit('nisha@example.com', { message: 'Hi\u202E there\u200B!\u0007\n\n\n\nThanks' });
    expect(res.status).toBe(201);
    expect((await json(res)).data).toMatchObject({ state: 'PENDING', fullName: 'Nisha Rao' });
    const [row] = await rowsFor('nisha@example.com');
    expect(row).toMatchObject({
      status: 'PENDING',
      requested_role: 'CANDIDATE',
      source: 'EMAIL_CODE',
      submit_count: 1,
    });
    expect(row!.message).toBe('Hi there!\n\nThanks');
    expect(String(row!.ip_hash)).toMatch(/^[0-9a-f]{64}$/);
    const audit = await t.db
      .prepare(`SELECT severity, actor_id FROM audit_logs WHERE action = 'request.submitted'`)
      .first<{ severity: string; actor_id: string }>();
    expect(audit).toEqual({ severity: 'MEDIUM', actor_id: 'system' });

    await submit('second@example.com');
    const digests = await t.db
      .prepare(
        `SELECT recipient_email FROM notifications WHERE template = 'access_request.digest' ORDER BY recipient_email`,
      )
      .all<{ recipient_email: string }>();
    // Founder and co-founder, once each this hour, not once per request.
    expect(digests.results.map((r) => r.recipient_email)).toEqual(['cofounder@test.com', 'founder@test.com']);
  });

  it('resubmitting while pending updates the same row instead of creating another', async () => {
    await submit('nisha@example.com');
    const again = await submit('NISHA@example.com', { message: 'Updated message' });
    expect(again.status).toBe(200);
    const rows = await rowsFor('nisha@example.com');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ message: 'Updated message', submit_count: 2 });
    const status = await json(await pub('GET', '/status', undefined, await proof('nisha@example.com')));
    expect(status.data).toMatchObject({ state: 'PENDING', message: 'Updated message' });
  });

  it('rejects a filled honeypot (silently) and a too-fast submit', async () => {
    const honey = await submit('bot@example.com', { website: 'http://spam.example' });
    expect(honey.status).toBe(200);
    expect((await json(honey)).data.state).toBe('PENDING');
    expect(await rowsFor('bot@example.com')).toHaveLength(0);

    const fast = await pub('POST', '', validForm(), await proof('fast@example.com', { ageMs: 500 }));
    expect(fast.status).toBe(400);
    expect(await rowsFor('fast@example.com')).toHaveLength(0);
  });

  it('validates consent, role, name and message length', async () => {
    expect((await submit('v@example.com', { consent: false })).status).toBe(400);
    expect((await submit('v@example.com', { requestedRole: 'FOUNDER' })).status).toBe(400);
    expect((await submit('v@example.com', { requestedRole: 'INTERVIEWER' })).status).toBe(400);
    expect((await submit('v@example.com', { fullName: '<script>alert(1)</script>' })).status).toBe(400);
    expect((await submit('v@example.com', { message: 'x'.repeat(501) })).status).toBe(400);
    expect(await rowsFor('v@example.com')).toHaveLength(0);
    const big = await pub('POST', '', { ...validForm(), message: 'y'.repeat(9000) }, await proof('v@example.com'));
    expect(big.status).toBe(413);
  });

  it('existing and suspended accounts never create requests', async () => {
    for (const email of ['candidate@test.com', 'suspended@test.com']) {
      const res = await submit(email);
      expect((await json(res)).data.state).toBe('REGISTERED');
      expect(await rowsFor(email)).toHaveLength(0);
    }
  });

  it('limits submissions to 3 per email per day and 10 per client per hour', async () => {
    for (let i = 0; i < 3; i++)
      expect((await submit('busy@example.com', { message: `try ${i}` })).status).toBeLessThan(300);
    expect((await submit('busy@example.com')).status).toBe(429);

    for (let i = 0; i < 10; i++) {
      expect((await submit(`ip${i}@example.com`, {}, '10.2.2.2')).status).toBe(201);
    }
    expect((await submit('ip10@example.com', {}, '10.2.2.2')).status).toBe(429);
  });

  it('stops accepting new requests when the pending queue is full', async () => {
    const now = new Date().toISOString();
    const stmts = [];
    for (let i = 0; i < MAX_PENDING_REQUESTS; i++) {
      stmts.push(
        t.db
          .prepare(
            `INSERT INTO access_requests (id, email, full_name, source, created_at, updated_at) VALUES (?, ?, 'X', 'GOOGLE', ?, ?)`,
          )
          .bind(`acr_fill${i}`, `fill${i}@example.com`, now, now),
      );
    }
    await t.db.batch(stmts);
    const status = await json(await pub('GET', '/status', undefined, await proof('late@example.com')));
    expect(status.data.state).toBe('CLOSED');
    expect((await json(await submit('late@example.com'))).data.state).toBe('CLOSED');
    expect(await rowsFor('late@example.com')).toHaveLength(0);
    // Someone already waiting can still update their request.
    expect((await submit('fill1@example.com', { message: 'still here' })).status).toBe(200);
  });

  it('checks Turnstile only when it is configured', async () => {
    const env = { TURNSTILE_SECRET: 'secret', TURNSTILE_SITE_KEY: 'site' };
    const status = await app.request('/auth/access-request/status', {}, env);
    expect(((await status.json()) as { data: { turnstileSiteKey: string } }).data.turnstileSiteKey).toBe('site');
    turnstileOk = false;
    const res = await app.request(
      '/auth/access-request',
      {
        method: 'POST',
        headers: { Origin: 'http://localhost', Cookie: await proof('ts@example.com'), 'X-Forwarded-For': '10.3.3.3' },
        body: JSON.stringify(validForm({ turnstileToken: 'tok' })),
      },
      env,
    );
    expect(res.status).toBe(400);
    expect(await rowsFor('ts@example.com')).toHaveLength(0);
  });
});

describe('admin review', () => {
  it('lists newest first with filters, search and counts; only admins can see it', async () => {
    await submit('one@example.com', { fullName: 'One Person' });
    await submit('two@example.com', { fullName: 'Two Person' });
    const res = await json(await admin('?status=PENDING', founderToken));
    expect(res.data.items.map((r: { email: string }) => r.email)).toEqual(['two@example.com', 'one@example.com']);
    expect(res.data.counts.PENDING).toBe(2);
    const search = await json(await admin('?status=ALL&search=one', founderToken));
    expect(search.data.items).toHaveLength(1);
    expect((await json(await admin('/summary', founderToken))).data).toEqual({ pending: 2 });

    const candidate = await insertSession(t.db, TEST_IDS.CANDIDATE_ID, SECRET);
    const interviewer = await insertSession(t.db, TEST_IDS.INTERVIEWER_ID, SECRET);
    expect((await admin('', candidate)).status).toBe(403);
    expect((await admin('/summary', interviewer)).status).toBe(403);
    const id = await pendingId('one@example.com');
    expect((await admin(`/${id}/approve`, interviewer, {})).status).toBe(403);
  });

  it('approve creates an INVITED account with the chosen role, audits CRITICAL and queues the email', async () => {
    await submit('nisha@example.com');
    const id = await pendingId('nisha@example.com');
    const res = await admin(`/${id}/approve`, founderToken, { role: 'INTERVIEWER' });
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({
      status: 'APPROVED',
      grantedRole: 'INTERVIEWER',
      decidedByName: 'Test Founder',
    });
    const user = await t.db
      .prepare(`SELECT role, status, full_name, email_verified FROM users WHERE email = 'nisha@example.com'`)
      .first();
    expect(user).toEqual({ role: 'INTERVIEWER', status: 'INVITED', full_name: 'Nisha Rao', email_verified: 1 });
    expect(
      await t.db
        .prepare(`SELECT severity FROM audit_logs WHERE action = 'request.approved' AND entity_id = ?`)
        .bind(id)
        .first(),
    ).toEqual({ severity: 'CRITICAL' });
    expect(await count(`SELECT COUNT(*) AS n FROM notifications WHERE template = 'access_request.approved'`)).toBe(1);

    // Decided requests cannot be decided again.
    const again = await admin(`/${id}/deny`, founderToken, {});
    expect(again.status).toBe(409);
    expect((await json(again)).error!.message).toMatch(/already approved by Test Founder/);
    // The requester's status now says they can sign in.
    expect((await json(await pub('GET', '/status', undefined, await proof('nisha@example.com')))).data.state).toBe(
      'REGISTERED',
    );
  });

  it('a co-founder cannot grant Founder; a founder can', async () => {
    await submit('a@example.com');
    const id = await pendingId('a@example.com');
    const co = await insertSession(t.db, COFOUNDER_ID, SECRET);
    expect((await admin(`/${id}/approve`, co, { role: 'FOUNDER' })).status).toBe(403);
    expect((await admin(`/${id}/approve`, co, { role: 'NOPE' })).status).toBe(400);
    expect((await admin(`/${id}/approve`, founderToken, { role: 'FOUNDER' })).status).toBe(200);
  });

  it('two admins deciding at once: exactly one wins, the other gets 409', async () => {
    await submit('race@example.com');
    const id = await pendingId('race@example.com');
    const co = await insertSession(t.db, COFOUNDER_ID, SECRET);
    const [a, b] = await Promise.all([
      admin(`/${id}/approve`, founderToken, {}),
      admin(`/${id}/deny`, co, { note: 'no' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM audit_logs WHERE entity_id = ? AND action LIKE 'request.%ed' AND action != 'request.submitted'`,
        id,
      ),
    ).toBe(1);
    const users = await count(`SELECT COUNT(*) AS n FROM users WHERE email = 'race@example.com'`);
    expect(users).toBe(a.status === 200 ? 1 : 0);
  });

  it('an email registered meanwhile: 409 and the request is closed without a second account', async () => {
    await submit('late@example.com');
    const id = await pendingId('late@example.com');
    const invite = await app.request(
      authedRequest('/api/users/invite', founderToken, {
        method: 'POST',
        body: JSON.stringify({ email: 'late@example.com', fullName: 'Late Person', role: 'CANDIDATE' }),
      }),
    );
    expect(invite.status).toBe(201);
    const res = await admin(`/${id}/approve`, founderToken, {});
    expect(res.status).toBe(409);
    expect((await json(res)).error!.message).toMatch(/already has an account/);
    expect((await rowsFor('late@example.com'))[0]).toMatchObject({ status: 'APPROVED' });
    expect(await count(`SELECT COUNT(*) AS n FROM users WHERE email = 'late@example.com'`)).toBe(1);
  });

  it('deny: polite email with the note only when shared, then a 30-day cooldown', async () => {
    await submit('deny@example.com');
    const id = await pendingId('deny@example.com');
    const res = await admin(`/${id}/deny`, founderToken, { note: 'We are full this term.', includeNote: true });
    expect(res.status).toBe(200);
    const db = getDb(t.db);
    const shared = await renderAccessRequestEmail(db, 'access_request.denied', id, 'https://app.example.com');
    expect('text' in shared && shared.text).toContain('We are full this term.');

    const status = await json(await pub('GET', '/status', undefined, await proof('deny@example.com')));
    expect(status.data).toMatchObject({ state: 'DENIED', decisionNote: 'We are full this term.' });
    expect(Date.parse(status.data.retryAfter) - Date.parse(status.data.decidedAt)).toBe(30 * DAY);
    expect((await json(await submit('deny@example.com'))).data.state).toBe('DENIED');
    expect(await rowsFor('deny@example.com')).toHaveLength(1);

    // After the cooldown they can ask again.
    await t.db
      .prepare(`UPDATE access_requests SET decided_at = ? WHERE id = ?`)
      .bind(new Date(Date.now() - 31 * DAY).toISOString(), id)
      .run();
    expect((await submit('deny@example.com')).status).toBe(201);
    expect(await rowsFor('deny@example.com')).toHaveLength(2);
  });

  it('a note that is not shared never reaches the requester', async () => {
    await submit('quiet@example.com');
    const id = await pendingId('quiet@example.com');
    await admin(`/${id}/deny`, founderToken, { note: 'Internal: looked like spam', includeNote: false });
    const mail = await renderAccessRequestEmail(getDb(t.db), 'access_request.denied', id, null);
    expect('text' in mail && mail.text).not.toContain('spam');
    const status = await json(await pub('GET', '/status', undefined, await proof('quiet@example.com')));
    expect(status.data.decisionNote).toBeNull();
    expect(await t.db.prepare(`SELECT severity FROM audit_logs WHERE action = 'request.denied'`).first()).toEqual({
      severity: 'HIGH',
    });
  });

  it('bulk approve reports each outcome', async () => {
    await submit('b1@example.com');
    await submit('b2@example.com');
    const id1 = await pendingId('b1@example.com');
    const id2 = await pendingId('b2@example.com');
    await admin(`/${id2}/deny`, founderToken, {});
    const res = await json(await admin('/bulk', founderToken, { action: 'approve', ids: [id1, id2, 'acr_missing'] }));
    expect(res.data).toMatchObject({ approved: 1, denied: 0, failed: 2 });
    expect(res.data.results.map((r: { outcome: string }) => r.outcome)).toEqual(['APPROVED', 'CONFLICT', 'NOT_FOUND']);
  });

  it('the digest email counts what is still pending and is skipped when nothing is', async () => {
    const db = getDb(t.db);
    expect(await renderAccessRequestEmail(db, 'access_request.digest', 'digest', null)).toEqual({
      skip: 'no pending access requests',
    });
    await submit('d@example.com');
    const mail = await renderAccessRequestEmail(db, 'access_request.digest', 'digest', 'https://app.example.com');
    expect(mail).toMatchObject({ subject: '1 access request waiting for review' });
    expect('text' in mail && mail.text).toContain('https://app.example.com/#/admin/requests');
  });
});

describe('retention', () => {
  it('expires PENDING after 30 days, deletes decisions after 180 days and old counters', async () => {
    const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
    const ins = (id: string, status: string, created: string, decided: string | null) =>
      t.db
        .prepare(
          `INSERT INTO access_requests (id, email, full_name, source, status, created_at, updated_at, decided_at)
           VALUES (?, ?, 'X', 'GOOGLE', ?, ?, ?, ?)`,
        )
        .bind(id, `${id}@example.com`, status, created, created, decided)
        .run();
    await ins('old_pending', 'PENDING', ago(31), null);
    await ins('new_pending', 'PENDING', ago(29), null);
    await ins('old_denied', 'DENIED', ago(200), ago(181));
    await ins('recent_denied', 'DENIED', ago(100), ago(90));
    await t.db
      .prepare(
        `INSERT INTO access_request_attempts (id, kind, key_hash, created_at) VALUES ('a1', 'SUBMIT_IP', 'h', ?), ('a2', 'SUBMIT_IP', 'h', ?)`,
      )
      .bind(ago(3), ago(1))
      .run();

    const res = await runAccessRequestRetention(getDb(t.db));
    expect(res).toEqual({ expired: 1, deletedRequests: 1, deletedAttempts: 1 });
    const statuses = (
      await t.db.prepare('SELECT id, status FROM access_requests ORDER BY id').all<{ id: string; status: string }>()
    ).results;
    expect(statuses).toEqual([
      { id: 'new_pending', status: 'PENDING' },
      { id: 'old_pending', status: 'EXPIRED' },
      { id: 'recent_denied', status: 'DENIED' },
    ]);
  });
});

describe('plain text', () => {
  it('sanitizePlainText strips control, bidi and zero-width characters', () => {
    expect(sanitizePlainText('a\u202Eb\u2066c\u200Dd\uFEFFe\u0000f\r\ng')).toBe('abcdef\ng');
  });
});

describe('merge aliases (docs/ACCOUNT_MERGE.md)', () => {
  /** The old address of an account merged into the test candidate (what a merge leaves behind). */
  async function addAlias(email: string) {
    await t.db
      .prepare(`INSERT INTO user_email_aliases (email, user_id, created_by) VALUES (?, ?, ?)`)
      .bind(email, TEST_IDS.CANDIDATE_ID, TEST_IDS.FOUNDER_ID)
      .run();
  }

  it('an alias address counts as an account: member notice on the code step, REGISTERED on submit', async () => {
    await addAlias('old.address@example.com');
    const res = await pub('POST', '/code', { email: 'Old.Address@example.com' });
    expect(res.status).toBe(200);
    expect(sent.find((m) => m.to === 'old.address@example.com')?.subject).toMatch(
      /about your mentorship platform access/i,
    );
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM auth_challenges WHERE purpose = 'ACCESS_REQUEST' AND email = 'old.address@example.com'`,
      ),
    ).toBe(0);

    const submitted = await submit('old.address@example.com');
    expect((await json(submitted)).data.state).toBe('REGISTERED');
    expect(await rowsFor('old.address@example.com')).toHaveLength(0);
  });

  it('approving a request whose address became an alias meanwhile closes it without creating an account', async () => {
    await submit('became.alias@example.com');
    const id = await pendingId('became.alias@example.com');
    await addAlias('BECAME.ALIAS@example.com');
    const res = await admin(`/${id}/approve`, founderToken, {});
    expect(res.status).toBe(409);
    expect((await json(res)).error!.message).toMatch(/already has an account/);
    expect((await rowsFor('became.alias@example.com'))[0]).toMatchObject({
      status: 'APPROVED',
      user_id: TEST_IDS.CANDIDATE_ID,
    });
    expect(await count(`SELECT COUNT(*) AS n FROM users WHERE email = 'became.alias@example.com'`)).toBe(0);
  });

  it('the database refuses an account whose email is an alias, whatever the path', async () => {
    await addAlias('taken.alias@example.com');
    await expect(
      t.db
        .prepare(
          `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
           VALUES ('usr_aliasclash', 'Taken.Alias@example.com', 'X', 'CANDIDATE', 1, 'INVITED', 'Asia/Kolkata', 'now', 'now')`,
        )
        .run(),
    ).rejects.toThrow(/EMAIL_IS_ALIAS/);
  });
});
