/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from the wire */
/**
 * Access requests end to end (docs/ACCESS_REQUESTS.md), against the real Worker, local D1 and the
 * mail sink: a stranger confirms their email with an access-request code, sends a request, the
 * founder approves it, the approval email arrives, and the new person signs in normally.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Client,
  emailsTo,
  expectError,
  lastSeq,
  localSql,
  okData,
  signIn,
  triggerCron,
  waitForEmails,
} from './helpers';

const FOUNDER = 'founder@e2e.test';
const NEWCOMER = 'newcomer@e2e.test';
const DENIED = 'declined@e2e.test';

/** An anonymous browser that keeps the access_proof cookie (Path=/auth) the Worker sets. */
class RequesterClient extends Client {
  proof: string | null = null;
  async call(method: string, path: string, body?: unknown) {
    const res = await this.req(method, path, body, {
      headers: this.proof ? { Cookie: `access_proof=${this.proof}` } : {},
    });
    const m = /access_proof=([^;]*)/.exec(res.headers.get('set-cookie') ?? '');
    if (m) this.proof = m[1] || null;
    return res;
  }
}

async function requestCode(client: RequesterClient, email: string): Promise<string> {
  const before = await lastSeq(email);
  okData(await client.call('POST', '/auth/access-request/code', { email }));
  const [mail] = await waitForEmails(email, (m) => m.seq > before && /request access/i.test(m.subject));
  const code = /code is: (\d{6})/.exec(mail?.text ?? '')?.[1];
  if (!code) throw new Error(`no access-request code for ${email}`);
  return code;
}

/** Code, verify, wait out the minimum fill time, submit. */
async function fileRequest(email: string, fullName: string) {
  const client = new RequesterClient(email);
  const code = await requestCode(client, email);
  const verified = okData(await client.call('POST', '/auth/access-request/verify', { email, code }));
  expect(verified).toMatchObject({ state: 'FORM', email, source: 'EMAIL_CODE' });
  expect(client.proof).toBeTruthy();
  await new Promise((r) => setTimeout(r, (verified.minFillSeconds ?? 3) * 1000 + 200));
  const sent = await client.call('POST', '/auth/access-request', {
    fullName,
    message: 'Hello! I would like to practise interviews.',
    consent: true,
    website: '',
  });
  expect(sent.status).toBe(201);
  expect(sent.body.data.state).toBe('PENDING');
  return { client, code };
}

let founder: Client;

beforeAll(async () => {
  // Earlier suites signed the founder in many times: age those codes past the 5-minute rate window.
  await localSql(
    `UPDATE auth_challenges SET created_at = '2000-01-01T00:00:00.000Z' WHERE email = '${FOUNDER}' AND consumed_at IS NOT NULL`,
  );
  founder = await signIn(FOUNDER);
});

// Leave the founder's code budget as we found it for the suites that run after this one.
afterAll(async () => {
  await localSql(
    `UPDATE auth_challenges SET created_at = '2000-01-01T00:00:00.000Z' WHERE email = '${FOUNDER}' AND consumed_at IS NOT NULL`,
  );
});

describe('Access requests', () => {
  it('the code request answers the same for members and strangers', async () => {
    const anon = new RequesterClient('anon');
    const a = await anon.call('POST', '/auth/access-request/code', { email: 'nobody-here@e2e.test' });
    const b = await anon.call('POST', '/auth/access-request/code', { email: FOUNDER });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.data).toEqual(b.body.data);
    // The member gets a "you already have an account" note, not a code.
    const notes = await waitForEmails(FOUNDER, (m) => /about your mentorship platform access request/i.test(m.subject));
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.at(-1)!.text).not.toMatch(/\b\d{6}\b/);
  });

  it('without a verified email nothing can be submitted', async () => {
    const anon = new RequesterClient('anon2');
    expectError(
      await anon.call('POST', '/auth/access-request', { fullName: 'X Y', consent: true, website: '' }),
      401,
      'UNAUTHORIZED',
    );
    const res = await anon.req(
      'POST',
      '/auth/access-request',
      { fullName: 'X Y', consent: true },
      { origin: 'https://evil.example' },
    );
    expect(res.status).toBe(403);
  });

  it('request -> founder approves -> approval email -> the newcomer signs in as an active candidate', async () => {
    const { client, code } = await fileRequest(NEWCOMER, 'Nia Newcomer');

    // The access-request code can never sign anyone in.
    expectError(await client.post('/auth/verify-otp', { email: NEWCOMER, code, timezone: 'Asia/Kolkata' }), 401);

    // The founder sees it (and the badge count) and approves it.
    const summary = okData(await founder.get('/api/access-requests/summary'));
    expect(summary.pending).toBeGreaterThanOrEqual(1);
    const list = okData(await founder.get('/api/access-requests?status=PENDING&search=newcomer'));
    const req = list.items.find((r: any) => r.email === NEWCOMER);
    expect(req).toMatchObject({ fullName: 'Nia Newcomer', source: 'EMAIL_CODE', requestedRole: 'CANDIDATE' });
    const approved = okData(await founder.post(`/api/access-requests/${req.id}/approve`, { role: 'CANDIDATE' }));
    expect(approved).toMatchObject({ status: 'APPROVED', grantedRole: 'CANDIDATE' });

    // A second decision loses with 409.
    expectError(await founder.post(`/api/access-requests/${req.id}/deny`, {}), 409, 'CONFLICT');

    // The cron delivers the approval email.
    await triggerCron();
    const mails = await waitForEmails(NEWCOMER, (m) => /was approved/i.test(m.subject));
    expect(mails).toHaveLength(1);

    // The requester's status now says "sign in".
    expect(okData(await client.call('GET', '/auth/access-request/status')).state).toBe('REGISTERED');

    // They sign in normally and become ACTIVE.
    const newcomer = await signIn(NEWCOMER);
    expect(newcomer.user).toMatchObject({ email: NEWCOMER, role: 'CANDIDATE', status: 'ACTIVE' });

    // Audit trail: submitted (MEDIUM) and approved (CRITICAL).
    const audit = okData(await founder.get(`/api/users/audit?action=request.approved`));
    expect(audit.some((a: any) => a.entityId === req.id && a.severity === 'CRITICAL')).toBe(true);
  });

  it('deny with a shared note: polite email, and the requester sees the decision and the cooldown', async () => {
    const { client } = await fileRequest(DENIED, 'Dee Clined');
    const list = okData(await founder.get('/api/access-requests?status=PENDING&search=declined'));
    const req = list.items.find((r: any) => r.email === DENIED);
    okData(
      await founder.post(`/api/access-requests/${req.id}/deny`, { note: 'We are full this term.', includeNote: true }),
    );
    await triggerCron();
    const [mail] = await waitForEmails(DENIED, (m) => /request to join/i.test(m.subject));
    expect(mail!.text).toContain('We are full this term.');
    const status = okData(await client.call('GET', '/auth/access-request/status'));
    expect(status).toMatchObject({ state: 'DENIED', decisionNote: 'We are full this term.' });
    expect(Date.parse(status.retryAfter)).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    // Inside the cooldown a new submission stores nothing.
    const again = await client.call('POST', '/auth/access-request', {
      fullName: 'Dee Clined',
      consent: true,
      website: '',
    });
    expect(again.body.data.state).toBe('DENIED');
    expect((await emailsTo(DENIED)).filter((m) => /request to join/i.test(m.subject))).toHaveLength(1);
  });
});
