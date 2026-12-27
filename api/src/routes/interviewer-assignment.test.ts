/**
 * Who can be assigned as an interviewer, and one interview at a time per interviewer
 * (docs/INTERVIEWER_ASSIGNMENT.md).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createTestApp,
  createTestDb,
  seedTestData,
  insertSession,
  authedRequest,
  TEST_IDS,
  disableAutoAssign,
} from '../test-helpers';
import { IST_ZONE, formatTimeRange } from '../../../shared/datetime';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const SLOT = 'slt_test000001'; // 2 seats in the seed
const INTERVIEWER2 = 'usr_intervw0002';
const COFOUNDER = 'usr_cofound0001';
const CANDIDATE2 = 'usr_candidt0002';

type Json = { ok: boolean; data: Record<string, unknown>; error?: { code: string; message: string } };

describe('interviewer assignment', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founder: string;

  const call = async (path: string, method: string, body?: unknown) => {
    const res = await app.request(
      authedRequest(path, founder, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    return { status: res.status, json: (await res.json()) as Json };
  };

  async function addUser(id: string, email: string, name: string, role: string) {
    const now = new Date().toISOString();
    await db.db
      .prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, 'ACTIVE', 'Asia/Kolkata', ?, ?)`,
      )
      .bind(id, email, name, role, now, now)
      .run();
  }

  async function book(candidateId: string): Promise<string> {
    const res = await call('/api/admin/bookings', 'POST', { candidateId, slotId: SLOT });
    expect(res.status).toBe(201);
    return String(res.json.data.id);
  }

  const assign = (bookingId: string, interviewerId: string | null) =>
    call(`/api/admin/bookings/${bookingId}/assign`, 'POST', { interviewerId });

  beforeEach(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    // These tests are about manual assignment: new bookings must start with no interviewer.
    await disableAutoAssign(db.db);
    await addUser(INTERVIEWER2, 'interviewer2@test.com', 'Second Interviewer', 'INTERVIEWER');
    await addUser(COFOUNDER, 'cofounder@test.com', 'Test Cofounder', 'CO_FOUNDER');
    await addUser(CANDIDATE2, 'candidate2@test.com', 'Second Candidate', 'CANDIDATE');
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
  });
  afterEach(() => db.close());

  it('defaults foundersCanInterview to false and validates it as a boolean', async () => {
    expect((await call('/api/settings', 'GET')).json.data.foundersCanInterview).toBe(false);
    const bad = await call('/api/settings', 'PATCH', { foundersCanInterview: 'yes' });
    expect(bad.status).toBe(400);
    const on = await call('/api/settings', 'PATCH', { foundersCanInterview: true });
    expect(on.json.data.foundersCanInterview).toBe(true);
  });

  it('refuses founders and co-founders by default, and allows them when the setting is on', async () => {
    const bk = await book(TEST_IDS.CANDIDATE_ID);
    for (const id of [TEST_IDS.FOUNDER_ID, COFOUNDER]) {
      const res = await assign(bk, id);
      expect(res.status).toBe(400);
      expect(res.json.error?.code).toBe('VALIDATION_ERROR');
      expect(res.json.error?.message).toMatch(/Founders are not interviewers/);
    }
    expect((await assign(bk, TEST_IDS.CANDIDATE_ID)).status).toBe(400);

    await call('/api/settings', 'PATCH', { foundersCanInterview: true });
    const ok = await assign(bk, TEST_IDS.FOUNDER_ID);
    expect(ok.status).toBe(200);
    expect(ok.json.data.interviewerId).toBe(TEST_IDS.FOUNDER_ID);
    // Candidates are never interviewers.
    expect((await assign(bk, TEST_IDS.CANDIDATE_ID)).status).toBe(400);
  });

  it('keeps an existing founder assignment readable and lets it be reassigned after the setting goes off', async () => {
    const bk = await book(TEST_IDS.CANDIDATE_ID);
    await call('/api/settings', 'PATCH', { foundersCanInterview: true });
    expect((await assign(bk, TEST_IDS.FOUNDER_ID)).status).toBe(200);
    await call('/api/settings', 'PATCH', { foundersCanInterview: false });

    const list = await call('/api/bookings', 'GET');
    const row = (list.json.data as unknown as Array<Record<string, unknown>>).find((b) => b.id === bk);
    expect(row).toMatchObject({ interviewerId: TEST_IDS.FOUNDER_ID, interviewerName: 'Test Founder' });

    // Re-sending the same id is a no-op, not an error.
    expect((await assign(bk, TEST_IDS.FOUNDER_ID)).status).toBe(200);
    const moved = await assign(bk, TEST_IDS.INTERVIEWER_ID);
    expect(moved.status).toBe(200);
    expect(moved.json.data.interviewerId).toBe(TEST_IDS.INTERVIEWER_ID);
    // Moving back to the founder is a new assignment, so the rule applies.
    expect((await assign(bk, TEST_IDS.FOUNDER_ID)).status).toBe(400);
  });

  it('a two-seat slot needs two different interviewers, with a clear busy message', async () => {
    const first = await book(TEST_IDS.CANDIDATE_ID);
    const second = await book(CANDIDATE2);
    expect((await assign(first, TEST_IDS.INTERVIEWER_ID)).status).toBe(200);

    const clash = await assign(second, TEST_IDS.INTERVIEWER_ID);
    expect(clash.status).toBe(409);
    expect(clash.json.error?.code).toBe('CONFLICT');
    const slot = await db.db
      .prepare('SELECT start_utc, end_utc FROM interview_slots WHERE id = ?')
      .bind(SLOT)
      .first<{ start_utc: string; end_utc: string }>();
    const range = formatTimeRange(slot!.start_utc, slot!.end_utc, IST_ZONE);
    expect(clash.json.error?.message).toBe(
      `Test Interviewer already has an interview ${range} IST (with Test Candidate). Choose another interviewer or time.`,
    );

    expect((await assign(second, INTERVIEWER2)).status).toBe(200);
    // Once they are taken off the first seat, they are free for the second.
    expect((await assign(first, null)).status).toBe(200);
    expect((await assign(second, TEST_IDS.INTERVIEWER_ID)).status).toBe(200);
  });
});
