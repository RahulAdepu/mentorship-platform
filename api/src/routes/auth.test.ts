import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, TEST_IDS } from '../test-helpers';

// Mock fetch for Resend API calls
vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string) => {
    if (url.includes('resend.com')) {
      return new Response(JSON.stringify({ id: 'mock-email-id' }), { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  }),
);

describe('Auth routes', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
  });
  afterAll(() => db.close());

  describe('POST /auth/request-otp', () => {
    it('returns 200 for valid email', async () => {
      const res = await app.request('/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify({ email: 'founder@test.com' }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: { sent: boolean } };
      expect(body.ok).toBe(true);
      expect(body.data.sent).toBe(true);
    });

    it('returns error for invalid email', async () => {
      const res = await app.request('/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify({ email: 'not-an-email' }),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('POST /auth/verify-otp', () => {
    it('returns error with wrong code', async () => {
      // First request an OTP
      await app.request('/auth/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify({ email: 'founder@test.com' }),
      });

      const res = await app.request('/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify({ email: 'founder@test.com', code: '000000' }),
      });
      expect(res.status).toBe(401);
      const body = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('UNAUTHORIZED');
    });
  });

  describe('GET /auth/session', () => {
    it('returns UNAUTHORIZED without cookie', async () => {
      const res = await app.request('/auth/session');
      expect(res.status).toBe(401);
      const body = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('returns user DTO with valid session', async () => {
      const token = await insertSession(db.db, TEST_IDS.FOUNDER_ID, 'test-session-secret-at-least-32-chars');
      const res = await app.request('/auth/session', {
        headers: { Cookie: `session=${token}` },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: { email: string; role: string } };
      expect(body.ok).toBe(true);
      expect(body.data.email).toBe('founder@test.com');
      expect(body.data.role).toBe('FOUNDER');
    });
  });

  describe('POST /auth/logout', () => {
    it('revokes session and clears cookie', async () => {
      const token = await insertSession(db.db, TEST_IDS.FOUNDER_ID, 'test-session-secret-at-least-32-chars');
      const res = await app.request('/auth/logout', {
        method: 'POST',
        headers: { Cookie: `session=${token}`, Origin: 'http://localhost' },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: { revoked: boolean } };
      expect(body.data.revoked).toBe(true);

      // Session should now be invalid
      const check = await app.request('/auth/session', {
        headers: { Cookie: `session=${token}` },
      });
      expect(check.status).toBe(401);
    });
  });
});
