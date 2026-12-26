import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';
import initSqlJs from 'sql.js';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { formatSlot, safeTimeZone } from '../../../shared/datetime';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';

describe('Timezone validation', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founderToken: string;
  let candidateToken: string;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    founderToken = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    candidateToken = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
  });
  afterAll(() => db.close());

  const tzOf = async (id: string) =>
    (await db.db.prepare('SELECT timezone FROM users WHERE id = ?').bind(id).first<{ timezone: string }>())!.timezone;

  it('PATCH /api/users/profile rejects an unknown IANA zone', async () => {
    const res = await app.request(
      authedRequest('/api/users/profile', candidateToken, {
        method: 'PATCH',
        body: JSON.stringify({ fullName: 'Test Candidate', timezone: 'Not/AZone' }),
      }),
    );
    expect(res.status).toBe(400);
    expect(await tzOf(TEST_IDS.CANDIDATE_ID)).toBe('Asia/Kolkata');
  });

  it('PATCH /api/users/profile accepts a valid IANA zone', async () => {
    const res = await app.request(
      authedRequest('/api/users/profile', candidateToken, {
        method: 'PATCH',
        body: JSON.stringify({ fullName: 'Test Candidate', timezone: 'America/New_York' }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await tzOf(TEST_IDS.CANDIDATE_ID)).toBe('America/New_York');
  });

  it('PATCH /api/users/profile without a timezone repairs an already-invalid stored zone', async () => {
    await db.db.prepare("UPDATE users SET timezone = 'Not/AZone' WHERE id = ?").bind(TEST_IDS.CANDIDATE_ID).run();
    const res = await app.request(
      authedRequest('/api/users/profile', candidateToken, {
        method: 'PATCH',
        body: JSON.stringify({ fullName: 'Test Candidate' }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await tzOf(TEST_IDS.CANDIDATE_ID)).toBe('Asia/Kolkata');
  });

  it('POST /api/users/invite rejects an unknown IANA zone', async () => {
    const res = await app.request(
      authedRequest('/api/users/invite', founderToken, {
        method: 'POST',
        body: JSON.stringify({
          email: 'tz-bad@test.com',
          fullName: 'Bad Zone',
          role: 'CANDIDATE',
          timezone: 'Not/AZone',
        }),
      }),
    );
    expect(res.status).toBe(400);
  });

  it('POST /api/users/invite defaults to Asia/Kolkata', async () => {
    const res = await app.request(
      authedRequest('/api/users/invite', founderToken, {
        method: 'POST',
        body: JSON.stringify({ email: 'tz-ok@test.com', fullName: 'Ok Zone', role: 'CANDIDATE' }),
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { timezone: string } };
    expect(body.data.timezone).toBe('Asia/Kolkata');
  });
});

describe('migration 0009 on a populated database', () => {
  it('adds timezone_source, defaults India rows and backfills chosen zones to manual', async () => {
    const SQL = await initSqlJs();
    const sqlite = new SQL.Database();
    const dir = fileURLToPath(new URL('../../../migrations/', import.meta.url));
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const before = files.filter((f) => f < '0009');
    for (const f of before) sqlite.run(readFileSync(dir + f, 'utf-8'));
    const insert = (id: string, tz: string) =>
      sqlite.run(
        `INSERT INTO users (id, email, full_name, role, status, timezone, created_at, updated_at)
         VALUES (?, ?, 'X', 'CANDIDATE', 'ACTIVE', ?, '2026-01-01', '2026-01-01')`,
        [id, `${id}@test.com`, tz],
      );
    insert('usr_in', 'Asia/Kolkata');
    insert('usr_alias', 'Asia/Calcutta');
    insert('usr_ny', 'America/New_York');
    sqlite.run(readFileSync(dir + files.find((f) => f.startsWith('0009'))!, 'utf-8'));
    const rows = sqlite.exec('SELECT id, timezone_source FROM users ORDER BY id')[0]!.values;
    expect(rows).toEqual([
      ['usr_alias', 'default'],
      ['usr_in', 'default'],
      ['usr_ny', 'manual'],
    ]);
    expect(() => sqlite.run("UPDATE users SET timezone_source = 'bogus' WHERE id = 'usr_in'")).toThrow(/CHECK/);
    sqlite.close();
  });
});

describe('shared/datetime with a bad stored zone', () => {
  const s = '2026-01-03T04:30:00.000Z';
  const e = '2026-01-03T05:30:00.000Z';

  it('falls back to IST instead of throwing on an invalid zone', () => {
    expect(safeTimeZone('Not/AZone')).toBe('Asia/Kolkata');
    expect(() => formatSlot(s, e, 'Not/AZone')).not.toThrow();
    expect(formatSlot(s, e, 'Not/AZone')).toBe(formatSlot(s, e, 'Asia/Kolkata'));
  });
});

describe('Timezone source: default -> auto, manual is never overwritten', () => {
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

  const row = async (id: string) =>
    (await db.db
      .prepare('SELECT timezone, timezone_source AS source FROM users WHERE id = ?')
      .bind(id)
      .first<{ timezone: string; source: string }>())!;

  const sync = (token: string, body: unknown) =>
    app.request(authedRequest('/api/me/timezone', token, { method: 'PATCH', body: JSON.stringify(body) }));

  type SyncBody = { data: { applied: boolean; user: { timezone: string; timezoneSource: string } } };

  it('new and seeded accounts start as default (Asia/Kolkata)', async () => {
    expect(await row(TEST_IDS.CANDIDATE_ID)).toEqual({ timezone: 'Asia/Kolkata', source: 'default' });
  });

  it('adopts the browser zone while the stored one is the default', async () => {
    const res = await sync(candidateToken, { timezone: 'America/Toronto' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as SyncBody;
    expect(body.data.applied).toBe(true);
    expect(body.data.user).toMatchObject({ timezone: 'America/Toronto', timezoneSource: 'auto' });
    expect(await row(TEST_IDS.CANDIDATE_ID)).toEqual({ timezone: 'America/Toronto', source: 'auto' });
  });

  it('is a no-op for the same zone, aliases included', async () => {
    const res = await sync(candidateToken, { timezone: 'America/Toronto' });
    expect(((await res.json()) as SyncBody).data.applied).toBe(false);
  });

  it('follows the browser again when an auto zone changes (the person moved)', async () => {
    const res = await sync(candidateToken, { timezone: 'Europe/London' });
    expect(((await res.json()) as SyncBody).data.applied).toBe(true);
    expect(await row(TEST_IDS.CANDIDATE_ID)).toEqual({ timezone: 'Europe/London', source: 'auto' });
  });

  it('a zone picked in PATCH /api/users/profile becomes manual and is never auto-replaced', async () => {
    const res = await app.request(
      authedRequest('/api/users/profile', candidateToken, {
        method: 'PATCH',
        body: JSON.stringify({ fullName: 'Test Candidate', timezone: 'Asia/Tokyo' }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await row(TEST_IDS.CANDIDATE_ID)).toEqual({ timezone: 'Asia/Tokyo', source: 'manual' });

    const again = await sync(candidateToken, { timezone: 'America/Toronto' });
    expect(again.status).toBe(200);
    const body = (await again.json()) as SyncBody;
    expect(body.data.applied).toBe(false);
    expect(body.data.user).toMatchObject({ timezone: 'Asia/Tokyo', timezoneSource: 'manual' });
    expect(await row(TEST_IDS.CANDIDATE_ID)).toEqual({ timezone: 'Asia/Tokyo', source: 'manual' });
  });

  it('saving the profile without changing the zone does not make it manual', async () => {
    await sync(interviewerToken, { timezone: 'America/Los_Angeles' });
    const res = await app.request(
      authedRequest('/api/users/profile', interviewerToken, {
        method: 'PATCH',
        body: JSON.stringify({ fullName: 'Test Interviewer', timezone: 'America/Los_Angeles' }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await row(TEST_IDS.INTERVIEWER_ID)).toEqual({ timezone: 'America/Los_Angeles', source: 'auto' });
  });

  it('a different zone saved in PUT /api/me/profile becomes manual', async () => {
    const res = await app.request(
      authedRequest('/api/me/profile', interviewerToken, {
        method: 'PUT',
        body: JSON.stringify({ timezone: 'Europe/Berlin' }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await row(TEST_IDS.INTERVIEWER_ID)).toEqual({ timezone: 'Europe/Berlin', source: 'manual' });
    const again = await sync(interviewerToken, { timezone: 'America/Los_Angeles' });
    expect(((await again.json()) as SyncBody).data.applied).toBe(false);
  });

  it.each([
    ['an unknown zone', { timezone: 'Mars/Olympus' }],
    ['an empty zone', { timezone: '' }],
    ['a missing zone', {}],
    ['a non-string zone', { timezone: 5 }],
    ['an over-long zone', { timezone: `America/${'X'.repeat(80)}` }],
  ])('rejects %s with 400 and changes nothing', async (_label, body) => {
    const before = await row(TEST_IDS.FOUNDER_ID);
    const res = await sync(founderToken, body);
    expect(res.status).toBe(400);
    expect(await row(TEST_IDS.FOUNDER_ID)).toEqual(before);
  });

  it('requires a session', async () => {
    const res = await app.request(
      new Request('http://localhost/api/me/timezone', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify({ timezone: 'America/Toronto' }),
      }),
    );
    expect(res.status).toBe(401);
  });

  it('invites stay default even when given a zone (it is a guess about the invitee)', async () => {
    const res = await app.request(
      authedRequest('/api/users/invite', founderToken, {
        method: 'POST',
        body: JSON.stringify({
          email: 'tz-src@test.com',
          fullName: 'Zone Source',
          role: 'CANDIDATE',
          timezone: 'Asia/Tokyo',
        }),
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { timezone: string; timezoneSource: string } };
    expect(body.data).toMatchObject({ timezone: 'Asia/Tokyo', timezoneSource: 'default' });
  });

  it('writes an audit entry when the zone is set from the browser', async () => {
    const n = await db.db
      .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'profile.timezoneAuto' AND entity_id = ?")
      .bind(TEST_IDS.CANDIDATE_ID)
      .first<{ n: number }>();
    expect(n!.n).toBe(2);
  });
});
