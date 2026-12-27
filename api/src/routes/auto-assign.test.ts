/**
 * Automatic interviewer assignment on new bookings (api/src/services/auto-assign.ts,
 * docs/INTERVIEWER_ASSIGNMENT.md "Automatic assignment"). Runs against a real local D1.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';
import { autoAssignInterviewer } from '../services/auto-assign';
import { getDb } from '../db/drizzle';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const SLOT1 = 'slt_test000001'; // 2 seats in the seed
const SLOT2 = 'slt_test000002'; // a later slot the same day, 2 seats
const CANDIDATE2 = 'usr_candidt0002';
const CANDIDATE3 = 'usr_candidt0003';
const INTERVIEWER2 = 'usr_intervw0002';

type Json = { ok: boolean; data: Record<string, unknown>; error?: { code: string; message: string } };

describe('automatic interviewer assignment', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founder: string;

  const call = async (token: string, path: string, method: string, body?: unknown) => {
    const res = await app.request(
      authedRequest(path, token, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    return { status: res.status, json: (await res.json()) as Json };
  };

  async function addUser(id: string, name: string, role: string, status = 'ACTIVE') {
    const now = new Date().toISOString();
    await db.db
      .prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, 'Asia/Kolkata', ?, ?)`,
      )
      .bind(id, `${id}@test.com`, name, role, status, now, now)
      .run();
  }

  /** Admin books a candidate into a slot and returns the new booking. */
  async function adminBook(candidateId: string, slotId: string) {
    const res = await call(founder, '/api/admin/bookings', 'POST', { candidateId, slotId });
    expect(res.status).toBe(201);
    return res.json.data as { id: string; interviewerId: string | null };
  }

  const interviewerOf = async (bookingId: string) =>
    (
      await db.db.prepare('SELECT interviewer_id AS id FROM bookings WHERE id = ?').bind(bookingId).first<{
        id: string | null;
      }>()
    )?.id ?? null;

  beforeEach(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    await addUser(CANDIDATE2, 'Second Candidate', 'CANDIDATE');
    await addUser(CANDIDATE3, 'Third Candidate', 'CANDIDATE');
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
  });
  afterEach(() => db.close());

  it('is on by default and can be switched off in Settings', async () => {
    expect((await call(founder, '/api/settings', 'GET')).json.data.autoAssignInterviewers).toBe(true);
    expect((await call(founder, '/api/settings', 'PATCH', { autoAssignInterviewers: 'yes' })).status).toBe(400);
    const off = await call(founder, '/api/settings', 'PATCH', { autoAssignInterviewers: false });
    expect(off.json.data.autoAssignInterviewers).toBe(false);
  });

  it('gives a candidate booking the free interviewer, emails them and records it as the system', async () => {
    const candidate = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
    const res = await call(candidate, '/api/bookings', 'POST', { slotId: SLOT1, idempotencyKey: 'k1', topicNote: '' });
    expect(res.status).toBe(201);
    const bookingId = String(res.json.data.id);
    expect(await interviewerOf(bookingId)).toBe(TEST_IDS.INTERVIEWER_ID);

    const mail = await db.db
      .prepare(`SELECT recipient_email AS email FROM notifications WHERE template = 'interviewer.assigned'`)
      .all<{ email: string }>();
    expect(mail.results.map((m) => m.email)).toEqual(['interviewer@test.com']);

    const audit = await db.db
      .prepare(`SELECT actor_id, summary FROM audit_logs WHERE action = 'bookings.autoAssignInterviewer'`)
      .first<{ actor_id: string; summary: string }>();
    expect(audit?.actor_id).toBe('system');
    expect(audit?.summary).toContain('Automatically assigned Test Interviewer');
  });

  it('leaves the booking blank when the only interviewer is busy at that time', async () => {
    const first = await adminBook(TEST_IDS.CANDIDATE_ID, SLOT1);
    expect(first.interviewerId).toBe(TEST_IDS.INTERVIEWER_ID);
    const second = await adminBook(CANDIDATE2, SLOT1); // same time, second seat
    expect(second.interviewerId).toBeNull();
    // A different time is fine for the same interviewer.
    const third = await adminBook(CANDIDATE3, SLOT2);
    expect(third.interviewerId).toBe(TEST_IDS.INTERVIEWER_ID);
  });

  it('shares work evenly: the interviewer with fewer upcoming interviews is picked', async () => {
    await addUser(INTERVIEWER2, 'Zed Interviewer', 'INTERVIEWER'); // sorts after "Test Interviewer" by name
    const a = await adminBook(TEST_IDS.CANDIDATE_ID, SLOT1);
    expect(a.interviewerId).toBe(TEST_IDS.INTERVIEWER_ID); // tie on 0: alphabetical
    const b = await adminBook(CANDIDATE2, SLOT2);
    expect(b.interviewerId).toBe(INTERVIEWER2); // Test Interviewer now has 1, Zed has 0
  });

  it('never picks founders unless "Founders can interview" is on, nor suspended interviewers', async () => {
    await db.db.prepare(`UPDATE users SET status = 'SUSPENDED' WHERE id = ?`).bind(TEST_IDS.INTERVIEWER_ID).run();
    const none = await adminBook(TEST_IDS.CANDIDATE_ID, SLOT1);
    expect(none.interviewerId).toBeNull(); // the founder is active but not an interviewer by default

    await call(founder, '/api/settings', 'PATCH', { foundersCanInterview: true });
    const withFounder = await adminBook(CANDIDATE2, SLOT2);
    expect(withFounder.interviewerId).toBe(TEST_IDS.FOUNDER_ID);
  });

  it('does nothing when switched off', async () => {
    await call(founder, '/api/settings', 'PATCH', { autoAssignInterviewers: false });
    const b = await adminBook(TEST_IDS.CANDIDATE_ID, SLOT1);
    expect(b.interviewerId).toBeNull();
  });

  it('does not replace an interviewer an admin already chose, and is safe to run twice', async () => {
    await addUser(INTERVIEWER2, 'Another Interviewer', 'INTERVIEWER');
    await call(founder, '/api/settings', 'PATCH', { autoAssignInterviewers: false });
    const b = await adminBook(TEST_IDS.CANDIDATE_ID, SLOT1);
    await call(founder, `/api/admin/bookings/${b.id}/assign`, 'POST', { interviewerId: INTERVIEWER2 });
    await call(founder, '/api/settings', 'PATCH', { autoAssignInterviewers: true });

    const ddb = getDb(db.db);
    expect(await autoAssignInterviewer(ddb, b.id)).toEqual({ assigned: false, reason: 'not-needed' });
    expect(await interviewerOf(b.id)).toBe(INTERVIEWER2);
  });

  it('two bookings at the same time never get the same interviewer, even when run together', async () => {
    await call(founder, '/api/settings', 'PATCH', { autoAssignInterviewers: false });
    const a = await adminBook(TEST_IDS.CANDIDATE_ID, SLOT1);
    const b = await adminBook(CANDIDATE2, SLOT1);
    await call(founder, '/api/settings', 'PATCH', { autoAssignInterviewers: true });

    // Only one interviewer exists: exactly one of the two racing bookings may get them.
    const ddb = getDb(db.db);
    const results = await Promise.all([autoAssignInterviewer(ddb, a.id), autoAssignInterviewer(ddb, b.id)]);
    expect(results.filter((r) => r.assigned)).toHaveLength(1);
    const assigned = [await interviewerOf(a.id), await interviewerOf(b.id)].filter(Boolean);
    expect(assigned).toEqual([TEST_IDS.INTERVIEWER_ID]);
  });
});
