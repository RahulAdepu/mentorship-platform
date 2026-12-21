import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';
import { formatTimeInZone, formatDualTime } from '../../../src/lib/timezone';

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

describe('src/lib/timezone client helpers', () => {
  const iso = '2026-01-03T04:30:00.000Z';

  it('falls back to Asia/Kolkata instead of throwing on an invalid zone', () => {
    expect(() => formatTimeInZone(iso, 'Not/AZone')).not.toThrow();
    expect(formatTimeInZone(iso, 'Not/AZone')).toBe(formatTimeInZone(iso, 'Asia/Kolkata'));
  });

  it('formatDualTime treats an invalid user zone as IST', () => {
    const r = formatDualTime(iso, 'Not/AZone');
    expect(r.local).toBe(r.ist);
    expect(r.sameAsIst).toBe(true);
  });
});
