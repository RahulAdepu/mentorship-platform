import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authedRequest, createTestApp, createTestDb, insertSession, seedTestData, TEST_IDS } from '../test-helpers';
import { auditSeverityOf } from '../../../shared/audit-severity';

const SECRET = 'test-session-secret-at-least-32-chars';

interface Item {
  id: string;
  timestampUtc: string;
  actorId: string;
  action: string;
  entityType: string;
  severity: string;
}

describe('GET /api/users/audit filters', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founder: string;
  let candidate: string;

  const rows: Array<[string, string, string, string, string]> = [
    // id, timestamp, actor, action, entity type
    ['aud_01', '2026-11-30T23:59:59.999Z', TEST_IDS.FOUNDER_ID, 'users.updateRole', 'user'],
    ['aud_02', '2026-12-01T00:00:00.000Z', TEST_IDS.FOUNDER_ID, 'settings.update', 'system_settings'],
    ['aud_03', '2026-12-02T10:00:00.000Z', TEST_IDS.CANDIDATE_ID, 'bookings.create', 'bookings'],
    ['aud_04', '2026-12-03T10:00:00.000Z', TEST_IDS.CANDIDATE_ID, 'auth.login', 'user'],
    ['aud_05', '2026-12-04T10:00:00.000Z', TEST_IDS.INTERVIEWER_ID, 'evaluations.publish', 'evaluations'],
    ['aud_06', '2026-12-05T23:59:59.999Z', TEST_IDS.FOUNDER_ID, 'users.invite', 'user'],
    ['aud_07', '2026-12-06T00:00:00.000Z', TEST_IDS.FOUNDER_ID, 'user.founder_bootstrap', 'user'],
  ];

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    candidate = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
    for (const [id, ts, actor, action, entity] of rows) {
      await db.db
        .prepare(
          `INSERT INTO audit_logs (id, timestamp_utc, actor_id, actor_role, action, entity_type, entity_id, summary, severity)
           VALUES (?, ?, ?, 'FOUNDER', ?, ?, 'x', 's', ?)`,
        )
        .bind(id, ts, actor, action, entity, auditSeverityOf(action))
        .run();
    }
  });
  afterAll(() => db.close());

  async function get(query = '', token = founder) {
    const res = await app.request(authedRequest(`/api/users/audit${query}`, token));
    return { status: res.status, body: (await res.json()) as { data: Item[]; nextCursor?: string | null } };
  }
  const ids = (items: Item[]) => items.map((i) => i.id);

  it('keeps the shape: newest first, an array in data, severity on each item', async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(ids(body.data)).toEqual(['aud_07', 'aud_06', 'aud_05', 'aud_04', 'aud_03', 'aud_02', 'aud_01']);
    expect(body.data[0]).toMatchObject({ action: 'user.founder_bootstrap', severity: 'CRITICAL' });
    expect(body.nextCursor).toBeNull();
  });

  it('filters by one severity or a comma list (case-insensitive, duplicates ignored)', async () => {
    expect(ids((await get('?severity=CRITICAL')).body.data)).toEqual(['aud_07', 'aud_02', 'aud_01']);
    expect(ids((await get('?severity=medium')).body.data)).toEqual(['aud_04']);
    expect(ids((await get('?severity=MEDIUM,critical,MEDIUM')).body.data)).toEqual([
      'aud_07',
      'aud_04',
      'aud_02',
      'aud_01',
    ]);
  });

  it('filters by exact action, action prefix, actor and entity type', async () => {
    expect(ids((await get('?action=users.invite')).body.data)).toEqual(['aud_06']);
    // 'users.' is a prefix; it must not pick up 'user.founder_bootstrap'.
    expect(ids((await get('?action=users.')).body.data)).toEqual(['aud_06', 'aud_01']);
    expect(ids((await get('?action=user.')).body.data)).toEqual(['aud_07']);
    expect(ids((await get(`?actorId=${TEST_IDS.CANDIDATE_ID}`)).body.data)).toEqual(['aud_04', 'aud_03']);
    expect(ids((await get('?entityType=user&severity=HIGH')).body.data)).toEqual(['aud_06']);
  });

  it('a comma list of actions and prefixes matches any of them (the Identity audit tab)', async () => {
    expect(ids((await get('?action=users.,user.,auth.')).body.data)).toEqual(['aud_07', 'aud_06', 'aud_04', 'aud_01']);
    expect(ids((await get('?action=settings.update,auth.login')).body.data)).toEqual(['aud_04', 'aud_02']);
    // Spaces and duplicates are ignored; the list combines with the other filters.
    expect(ids((await get('?action=users.,%20users.,auth.&severity=MEDIUM')).body.data)).toEqual(['aud_04']);
    const first = await get('?action=users.,user.,auth.&limit=2');
    expect(ids(first.body.data)).toEqual(['aud_07', 'aud_06']);
    const second = await get(`?action=users.,user.,auth.&limit=2&cursor=${first.body.nextCursor}`);
    expect(ids(second.body.data)).toEqual(['aud_04', 'aud_01']);
    expect(second.body.nextCursor).toBeNull();
  });

  it('date range is inclusive UTC days', async () => {
    expect(ids((await get('?from=2026-12-01&to=2026-12-05')).body.data)).toEqual([
      'aud_06',
      'aud_05',
      'aud_04',
      'aud_03',
      'aud_02',
    ]);
    expect(ids((await get('?from=2026-12-06')).body.data)).toEqual(['aud_07']);
    expect(ids((await get('?to=2026-11-30')).body.data)).toEqual(['aud_01']);
    expect(ids((await get('?from=2026-12-01&to=2026-12-01')).body.data)).toEqual(['aud_02']);
  });

  it('pages with limit and cursor, filters included', async () => {
    const first = await get('?severity=CRITICAL,HIGH&limit=2');
    expect(ids(first.body.data)).toEqual(['aud_07', 'aud_06']);
    expect(first.body.nextCursor).toBeTruthy();
    const second = await get(`?severity=CRITICAL,HIGH&limit=2&cursor=${first.body.nextCursor}`);
    expect(ids(second.body.data)).toEqual(['aud_05', 'aud_03']);
    const third = await get(`?severity=CRITICAL,HIGH&limit=2&cursor=${second.body.nextCursor}`);
    expect(ids(third.body.data)).toEqual(['aud_02', 'aud_01']);
    expect(third.body.nextCursor).toBeNull();
  });

  it('empty values mean no filter', async () => {
    expect((await get('?severity=&action=&from=')).body.data).toHaveLength(rows.length);
  });

  it.each([
    ['?severity=LOW', /severity/],
    ['?severity=,', /severity/],
    ['?severity=HIGH,LOW', /severity/],
    ['?action=users.%27%3B--', /action/],
    ['?action=..', /action/],
    ['?action=users.,', /action/],
    ['?action=users.,bookings.%27%3B--', /action/],
    [`?action=${Array.from({ length: 11 }, (_, i) => `a${'b'.repeat(i)}.`).join(',')}`, /up to 10/],
    ['?actorId=a%20b', /actorId/],
    ['?entityType=User', /entityType/],
    ['?from=2026-13-01', /from/],
    ['?from=2026-02-30', /from/],
    ['?to=yesterday', /to/],
    ['?from=2026-12-05&to=2026-12-01', /on or before/],
    ['?limit=0', /limit/],
    ['?cursor=garbage', /cursor/i],
  ])('400 on bad input %s', async (query, message) => {
    const { status, body } = await get(query);
    expect(status).toBe(400);
    expect((body as unknown as { error: { code: string; message: string } }).error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringMatching(message),
    });
  });

  it('still needs audit.view', async () => {
    expect((await get('?severity=CRITICAL', candidate)).status).toBe(403);
  });

  it('the user drawer history carries severity too', async () => {
    await db.db
      .prepare(
        `INSERT INTO audit_logs (id, timestamp_utc, actor_id, actor_role, action, entity_type, entity_id, summary, severity)
         VALUES ('aud_drawer', '2026-12-07T00:00:00.000Z', ?, 'FOUNDER', 'users.updateStatus', 'user', ?, 'Suspended', 'CRITICAL')`,
      )
      .bind(TEST_IDS.FOUNDER_ID, TEST_IDS.CANDIDATE_ID)
      .run();
    const res = await app.request(authedRequest(`/api/users/${TEST_IDS.CANDIDATE_ID}/detail`, founder));
    const body = (await res.json()) as { data: { audit: Item[] } };
    expect(body.data.audit.find((a) => a.id === 'aud_drawer')).toMatchObject({ severity: 'CRITICAL' });
  });
});
