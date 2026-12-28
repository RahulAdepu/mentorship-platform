import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';

type Settings = {
  bookingsOpen: boolean;
  registrationMode: string;
  defaultDurationMin: number;
  bufferMinutes: number;
  windowStartHourIst: number;
  windowEndHourIst: number;
  maxActiveBookingsPerCandidate: number;
  defaultBreaks: Array<{ id: string; label: string; startMinuteIst: number; endMinuteIst: number }>;
  defaultRubric: Array<{ id: string; label: string; maxScore: number }>;
};

describe('Settings routes (/api/settings, used by d1Adapter.getSettings/updateSettings)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founderToken: string;
  let candidateToken: string;
  let interviewerToken: string;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    founderToken = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    candidateToken = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
    interviewerToken = await insertSession(db.db, TEST_IDS.INTERVIEWER_ID, SECRET);
  });
  afterAll(() => db.close());

  const patch = (token: string, body: unknown) =>
    app.request(authedRequest('/api/settings', token, { method: 'PATCH', body: JSON.stringify(body) }));

  it('requires authentication', async () => {
    const res = await app.request('/api/settings');
    expect(res.status).toBe(401);
  });

  it('GET returns the full PlatformSettings object as data for any signed-in role', async () => {
    for (const token of [founderToken, interviewerToken, candidateToken]) {
      const res = await app.request(authedRequest('/api/settings', token));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: Settings };
      expect(body.ok).toBe(true);
      expect(body.data.defaultRubric.length).toBeGreaterThan(0);
      expect(body.data.registrationMode).toBe('INVITE_ONLY');
      expect(typeof body.data.bookingsOpen).toBe('boolean');
    }
  });

  it('PATCH is forbidden for non-admins', async () => {
    expect((await patch(candidateToken, { bookingsOpen: false })).status).toBe(403);
    expect((await patch(interviewerToken, { bookingsOpen: false })).status).toBe(403);
  });

  it('PATCH persists JSON-encoded values, returns merged settings and audits', async () => {
    const rubric = [
      { id: 'problem_solving', label: 'Problem Solving', maxScore: 5 },
      { id: 'c_abc123', label: 'System design', maxScore: 10 },
    ];
    const res = await patch(founderToken, { bookingsOpen: false, bufferMinutes: 10, defaultRubric: rubric });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: Settings };
    expect(body.data.bookingsOpen).toBe(false);
    expect(body.data.bufferMinutes).toBe(10);
    expect(body.data.defaultRubric).toEqual(rubric);
    expect(body.data.windowStartHourIst).toBe(9);

    const row = await db.db
      .prepare("SELECT value, updated_by FROM system_settings WHERE key = 'bookingsOpen'")
      .first<{ value: string; updated_by: string }>();
    expect(row).toEqual({ value: 'false', updated_by: TEST_IDS.FOUNDER_ID });

    const audit = await db.db
      .prepare("SELECT actor_id, entity_type FROM audit_logs WHERE action = 'settings.update'")
      .first<{ actor_id: string; entity_type: string }>();
    expect(audit).toEqual({ actor_id: TEST_IDS.FOUNDER_ID, entity_type: 'system_settings' });

    const again = await app.request(authedRequest('/api/settings', candidateToken));
    const againBody = (await again.json()) as { data: Settings };
    expect(againBody.data.bookingsOpen).toBe(false);
    expect(againBody.data.defaultRubric).toEqual(rubric);
  });

  it.each([
    ['unknown key', { notASetting: 1 }],
    ['wrong type', { bookingsOpen: 'yes' }],
    ['bad enum', { registrationMode: 'EVERYONE' }],
    ['bad duration', { defaultDurationMin: 30 }],
    ['buffer out of range', { bufferMinutes: 90 }],
    ['non-integer', { cancelCutoffHours: 1.5 }],
    ['end before start', { windowStartHourIst: 18, windowEndHourIst: 10 }],
    ['end before stored start', { windowEndHourIst: 8 }],
    ['capacity zero', { defaultCapacityPerSlot: 0 }],
    ['capacity two', { defaultCapacityPerSlot: 2 }],
    ['max active zero', { maxActiveBookingsPerCandidate: 0 }],
    ['empty rubric', { defaultRubric: [] }],
    ['rubric bad maxScore', { defaultRubric: [{ id: 'abc', label: 'Label', maxScore: 50 }] }],
    [
      'rubric duplicate id',
      {
        defaultRubric: [
          { id: 'abc', label: 'One', maxScore: 5 },
          { id: 'abc', label: 'Two', maxScore: 5 },
        ],
      },
    ],
    ['rubric not array', { defaultRubric: 'nope' }],
    [
      'break end before start',
      { defaultBreaks: [{ id: 'brk_1', label: 'Tea', startMinuteIst: 700, endMinuteIst: 600 }] },
    ],
    ['break missing label', { defaultBreaks: [{ id: 'brk_1', label: '', startMinuteIst: 600, endMinuteIst: 615 }] }],
    ['body not object', [1, 2]],
    ['empty patch', {}],
  ])('PATCH rejects %s with 400 and writes nothing', async (_name, body) => {
    const before = await db.db.prepare('SELECT COUNT(*) AS n FROM system_settings').first<{ n: number }>();
    const res = await patch(founderToken, body);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(json.error.code).toBe('VALIDATION_ERROR');
    const after = await db.db.prepare('SELECT COUNT(*) AS n FROM system_settings').first<{ n: number }>();
    expect(after!.n).toBe(before!.n);
  });

  it('settings rejects defaultCapacityPerSlot 2', async () => {
    const res = await patch(founderToken, { defaultCapacityPerSlot: 2 });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Each slot seats one candidate.' });
  });

  it('PATCH accepts the full template payload ScheduleManagerPage sends', async () => {
    const res = await patch(founderToken, {
      windowStartHourIst: 10,
      windowEndHourIst: 18,
      defaultDurationMin: 45,
      bufferMinutes: 15,
      defaultCapacityPerSlot: 1,
      cancelCutoffHours: 12,
      bookingDeadlineHours: 24,
      maxActiveBookingsPerCandidate: 2,
      defaultBreaks: [{ id: 'brk_1700000000000', label: 'Lunch', startMinuteIst: 780, endMinuteIst: 840 }],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Settings };
    expect(body.data.defaultDurationMin).toBe(45);
    expect(body.data.maxActiveBookingsPerCandidate).toBe(2);
    expect(body.data.defaultBreaks).toEqual([
      { id: 'brk_1700000000000', label: 'Lunch', startMinuteIst: 780, endMinuteIst: 840 },
    ]);
  });
});
