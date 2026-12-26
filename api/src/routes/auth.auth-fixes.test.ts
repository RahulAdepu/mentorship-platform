import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, TEST_IDS } from '../test-helpers';
import { hashWithPepper } from '../lib/crypto';

const PEPPER = 'test-otp-pepper-string';

// Google sign-in is covered in auth-google.test.ts.
vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string) => {
    if (String(url).includes('resend.com')) return new Response('{"id":"x"}', { status: 200 });
    return new Response('Not found', { status: 404 });
  }),
);

describe('auth security fixes', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
  });
  afterAll(() => db.close());

  async function insertChallenge(id: string, email: string, code: string) {
    const codeHash = await hashWithPepper(code, `otp|${email}`, PEPPER);
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    await db.db
      .prepare('INSERT INTO auth_challenges (id, email, code_hash, expires_at) VALUES (?, ?, ?, ?)')
      .bind(id, email, codeHash, expiresAt)
      .run();
  }

  function verify(email: string, code: string) {
    return app.request('/auth/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify({ email, code }),
    });
  }

  describe('OTP attempt cap under concurrency', () => {
    it('evaluates at most 5 guesses even when 20 arrive in parallel', async () => {
      await insertChallenge('otp_race_wrong', 'candidate@test.com', '123456');
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) => verify('candidate@test.com', String(900000 + i))),
      );
      const evaluated = results.filter((r) => r.status === 401).length;
      expect(evaluated).toBeLessThanOrEqual(5);
      expect(results.filter((r) => r.status === 429).length).toBe(20 - evaluated);

      const row = await db.db
        .prepare('SELECT attempts FROM auth_challenges WHERE id = ?')
        .bind('otp_race_wrong')
        .first<{ attempts: number }>();
      expect(row!.attempts).toBeLessThanOrEqual(5);

      // The right code is now locked out too.
      expect((await verify('candidate@test.com', '123456')).status).toBe(429);
    });

    it('lets a correct code mint only one session when replayed in parallel', async () => {
      await insertChallenge('otp_race_right', 'interviewer@test.com', '654321');
      const results = await Promise.all(Array.from({ length: 5 }, () => verify('interviewer@test.com', '654321')));
      expect(results.filter((r) => r.status === 200).length).toBe(1);

      const sessions = await db.db
        .prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?')
        .bind(TEST_IDS.INTERVIEWER_ID)
        .first<{ n: number }>();
      expect(sessions!.n).toBe(1);
    });
  });

  it('answers malformed JSON with 400 VALIDATION_ERROR', async () => {
    const res = await app.request('/auth/request-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: '{"email":',
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
  });
});
