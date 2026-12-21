import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

describe('Users routes', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founderToken: string;
  let candidateToken: string;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    founderToken = await insertSession(db.db, TEST_IDS.FOUNDER_ID, 'test-session-secret-at-least-32-chars');
    candidateToken = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, 'test-session-secret-at-least-32-chars');
  });
  afterAll(() => db.close());

  describe('GET /api/users', () => {
    it('requires authentication', async () => {
      const res = await app.request('/api/users');
      expect(res.status).toBe(401);
    });

    it('returns user list for admin', async () => {
      const res = await app.request(authedRequest('/api/users', founderToken));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: Array<{ email: string }> };
      expect(body.ok).toBe(true);
      expect(body.data.length).toBeGreaterThanOrEqual(3);
    });

    it('denies CANDIDATE access', async () => {
      const res = await app.request(authedRequest('/api/users', candidateToken));
      expect(res.status).toBe(403);
    });
  });

  describe('POST /api/users/invite', () => {
    it('creates an invited user', async () => {
      const res = await app.request(
        authedRequest('/api/users/invite', founderToken, {
          method: 'POST',
          body: JSON.stringify({
            email: 'new-user@test.com',
            fullName: 'New User',
            role: 'CANDIDATE',
          }),
        }),
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as { ok: boolean; data: { email: string; status: string; role: string } };
      expect(body.ok).toBe(true);
      expect(body.data.email).toBe('new-user@test.com');
      expect(body.data.status).toBe('INVITED');
      expect(body.data.role).toBe('CANDIDATE');
    });

    it('rejects duplicate email', async () => {
      const res = await app.request(
        authedRequest('/api/users/invite', founderToken, {
          method: 'POST',
          body: JSON.stringify({
            email: 'founder@test.com',
            fullName: 'Duplicate',
            role: 'CANDIDATE',
          }),
        }),
      );
      expect(res.status).toBe(409);
    });
  });

  describe('PATCH /api/users/:id/role', () => {
    it('changes role', async () => {
      const res = await app.request(
        authedRequest(`/api/users/${TEST_IDS.INTERVIEWER_ID}/role`, founderToken, {
          method: 'PATCH',
          body: JSON.stringify({ role: 'CO_FOUNDER' }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: { role: string } };
      expect(body.data.role).toBe('CO_FOUNDER');

      // Restore
      await app.request(
        authedRequest(`/api/users/${TEST_IDS.INTERVIEWER_ID}/role`, founderToken, {
          method: 'PATCH',
          body: JSON.stringify({ role: 'INTERVIEWER' }),
        }),
      );
    });

    it('prevents demoting the only founder', async () => {
      const res = await app.request(
        authedRequest(`/api/users/${TEST_IDS.FOUNDER_ID}/role`, founderToken, {
          method: 'PATCH',
          body: JSON.stringify({ role: 'CO_FOUNDER' }),
        }),
      );
      expect(res.status).toBe(409);
    });
  });
});
