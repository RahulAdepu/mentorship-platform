/**
 * Every path that confirms or moves a booking queues an email that, once delivered, carries the
 * booked time of the booking it points at (not a stale one), plus the interviewer's emails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createTestApp,
  createTestDb,
  seedTestData,
  insertSession,
  authedRequest,
  TEST_IDS,
  disableAutoAssign,
} from '../test-helpers';
import { getDb } from '../db/drizzle';
import { processNotificationQueue } from './notifications';

const sent: Array<{ to: string; subject: string; text: string; html?: string }> = [];
vi.stubGlobal(
  'fetch',
  vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    sent.push({ to: body.to[0], subject: body.subject, text: body.text, html: body.html });
    return new Response(JSON.stringify({ id: 'mock' }), { status: 200 });
  }),
);

const SECRET = 'test-session-secret-at-least-32-chars';
// Seeded slots on the next Saturday: slot 1 04:30Z = 10:00 AM IST, slot 2 06:00Z = 11:30 AM IST.
const SLOT1_IST = '10–11 AM IST';
const SLOT2_IST = '11:30 AM–12:30 PM IST';

let db: Awaited<ReturnType<typeof createTestDb>>;
let app: ReturnType<typeof createTestApp>;
let candidate: string;
let founder: string;

async function call(token: string, path: string, method: string, body?: unknown) {
  const res = await app.request(
    authedRequest(path, token, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  return { status: res.status, json: (await res.json()) as { data: Record<string, unknown> & { id: string } } };
}

async function queued(template: string) {
  const r = await db.db
    .prepare(
      'SELECT recipient_email, payload FROM notifications WHERE template = ? AND channel = ? ORDER BY created_at',
    )
    .bind(template, 'EMAIL')
    .all<{ recipient_email: string; payload: string }>();
  return r.results.map((x) => ({ to: x.recipient_email, ...(JSON.parse(x.payload) as { entityId?: string }) }));
}

async function deliver() {
  sent.length = 0;
  await processNotificationQueue(getDb(db.db), {
    RESEND_API_KEY: 'k',
    APP_URL: 'https://app.example.com',
  });
  return [...sent];
}

describe('booking emails carry the booked time', () => {
  beforeEach(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    // These tests are about manual assignment: new bookings must start with no interviewer.
    await disableAutoAssign(db.db);
    candidate = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    await db.db
      .prepare("UPDATE users SET timezone = 'America/New_York' WHERE id = ?")
      .bind(TEST_IDS.CANDIDATE_ID)
      .run();
    await db.db.prepare("UPDATE users SET timezone = 'Europe/London' WHERE id = ?").bind(TEST_IDS.INTERVIEWER_ID).run();
  });
  afterEach(() => db.close());

  const book = () =>
    call(candidate, '/api/bookings', 'POST', { slotId: 'slt_test000001', idempotencyKey: 'k1', topicNote: '' });

  it('candidate booking: confirmation with IST, own time zone, duration and app link', async () => {
    const res = await book();
    expect(res.status).toBe(201);
    expect(await queued('booking.confirmed')).toEqual([{ to: 'candidate@test.com', entityId: res.json.data.id }]);

    const [mail] = await deliver();
    expect(mail!.to).toBe('candidate@test.com');
    expect(mail!.subject).toMatch(/^Interview confirmed: \w{3}, \w{3} \d{1,2} · 10–11 AM IST ✅$/);
    expect(mail!.text).toContain('Hi Test Candidate,');
    expect(mail!.text).toContain(SLOT1_IST);
    expect(mail!.text).toMatch(/Your time: Fri, \w{3} \d{1,2} · 11:30 PM–12:30 AM \(\+1\) EST/);
    expect(mail!.text).toContain('Duration: 60 minutes');
    expect(mail!.text).toContain('Interviewer: To be assigned');
    expect(mail!.text).toContain('https://app.example.com');
    expect(mail!.html).toContain(SLOT1_IST);
  });

  it('admin manual booking: confirmation to the candidate', async () => {
    const res = await call(founder, '/api/admin/bookings', 'POST', {
      candidateId: TEST_IDS.CANDIDATE_ID,
      slotId: 'slt_test000002',
    });
    expect(res.status).toBe(201);
    expect(await queued('booking.confirmed')).toEqual([{ to: 'candidate@test.com', entityId: res.json.data.id }]);
    const [mail] = await deliver();
    expect(mail!.text).toContain(SLOT2_IST);
  });

  it('assigning an interviewer sends them the time in IST and their own zone', async () => {
    const bk = (await book()).json.data.id;
    await deliver();
    const res = await call(founder, `/api/admin/bookings/${bk}/assign`, 'POST', {
      interviewerId: TEST_IDS.INTERVIEWER_ID,
    });
    expect(res.status).toBe(200);
    expect(await queued('interviewer.assigned')).toEqual([
      { to: 'interviewer@test.com', entityId: bk, recipientRole: 'INTERVIEWER' },
    ]);
    const [mail] = await deliver();
    expect(mail!.to).toBe('interviewer@test.com');
    expect(mail!.subject).toMatch(/^Interview assigned: Test Candidate, /);
    expect(mail!.text).toContain(SLOT1_IST);
    expect(mail!.text).toMatch(/Your time: \w{3}, \w{3} \d{1,2} · 4:30–5:30 AM GMT/);
  });

  it('candidate reschedule: the moved email shows the new time; the old interviewer is told', async () => {
    const bk = (await book()).json.data.id;
    await call(founder, `/api/admin/bookings/${bk}/assign`, 'POST', { interviewerId: TEST_IDS.INTERVIEWER_ID });
    await deliver();

    const res = await call(candidate, `/api/bookings/${bk}/reschedule`, 'POST', {
      newSlotId: 'slt_test000002',
      reason: 'Clash with work',
      idempotencyKey: 'k2',
    });
    expect(res.status).toBe(200);
    const newId = res.json.data.id;
    expect(await queued('booking.rescheduled')).toEqual([{ to: 'candidate@test.com', entityId: newId }]);
    expect(await queued('booking.cancelled')).toEqual([
      { to: 'interviewer@test.com', entityId: bk, recipientRole: 'INTERVIEWER' },
    ]);

    const mails = await deliver();
    const moved = mails.find((m) => m.to === 'candidate@test.com')!;
    expect(moved.subject).toMatch(/^Interview moved: .*11:30 AM–12:30 PM IST 🔄$/);
    expect(moved.text).toContain(SLOT2_IST);
    expect(moved.text).not.toContain(SLOT1_IST);
    const released = mails.find((m) => m.to === 'interviewer@test.com')!;
    expect(released.subject).toMatch(/^Interview removed from your schedule: Test Candidate/);
    expect(released.text).toContain(SLOT1_IST);
  });

  it('switch approval: the moved email shows the target slot time', async () => {
    const bk = (await book()).json.data.id;
    await deliver();
    const sr = await call(candidate, '/api/bookings/switch-requests', 'POST', {
      requesterBookingId: bk,
      targetSlotId: 'slt_test000002',
      reason: 'Clash at work',
    });
    expect(sr.status).toBe(201);
    const review = await call(founder, `/api/admin/switch-requests/${sr.json.data.id}/review`, 'POST', {
      decision: 'APPROVE',
      reviewNote: '',
    });
    expect(review.status).toBe(200);
    const [q] = await queued('booking.rescheduled');
    expect(q!.entityId).not.toBe(bk);
    const [mail] = await deliver();
    expect(mail!.text).toContain(SLOT2_IST);
  });

  it('cancellation names the cancelled time', async () => {
    const bk = (await book()).json.data.id;
    await deliver();
    const res = await call(candidate, `/api/bookings/${bk}`, 'DELETE', { reason: 'Not available' });
    expect(res.status).toBe(200);
    const [mail] = await deliver();
    expect(mail!.subject).toMatch(/^Interview cancelled: /);
    expect(mail!.text).toContain(SLOT1_IST);
  });

  it('a confirmation still queued when the booking is moved is sent with a note, not a wrong time', async () => {
    const bk = (await book()).json.data.id;
    await call(candidate, `/api/bookings/${bk}/reschedule`, 'POST', {
      newSlotId: 'slt_test000002',
      reason: 'Clash with work',
      idempotencyKey: 'k3',
    });
    const mails = await deliver();
    const confirmed = mails.find((m) => m.subject.startsWith('Interview confirmed'))!;
    expect(confirmed.text).toContain(SLOT1_IST);
    expect(confirmed.text).toMatch(/since been moved/);
    const moved = mails.find((m) => m.subject.startsWith('Interview moved'))!;
    expect(moved.text).toContain(SLOT2_IST);
  });
});
