import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestApp, createTestDb } from '../test-helpers';

// createTestApp sets FOUNDER_EMAIL = 'founder@test.com'.
vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string) => {
    if (url.includes('resend.com')) return new Response(JSON.stringify({ id: 'mock' }), { status: 200 });
    return new Response('Not found', { status: 404 });
  }),
);

function requestOtp(app: ReturnType<typeof createTestApp>, email: string) {
  return app.request('/auth/request-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
    body: JSON.stringify({ email }),
  });
}

async function count(db: D1Database, sql: string, ...args: unknown[]) {
  return (
    (await db
      .prepare(sql)
      .bind(...args)
      .first<number>('n')) ?? 0
  );
}

describe('Founder bootstrap on an empty, invite-only database', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;

  beforeEach(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
  });
  afterEach(() => db.close());

  it('creates the FOUNDER_EMAIL user as an active founder on first OTP request', async () => {
    const res = await requestOtp(app, '  Founder@Test.COM ');
    expect(res.status).toBe(200);

    const user = await db.db
      .prepare('SELECT id, email, role, status FROM users WHERE email = ?')
      .bind('founder@test.com')
      .first<{ id: string; email: string; role: string; status: string }>();
    expect(user).toMatchObject({ email: 'founder@test.com', role: 'FOUNDER', status: 'ACTIVE' });

    expect(
      await count(
        db.db,
        "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'user.founder_bootstrap' AND entity_id = ?",
        user!.id,
      ),
    ).toBe(1);
    // An OTP challenge was issued, so the founder can actually sign in.
    expect(await count(db.db, 'SELECT COUNT(*) AS n FROM auth_challenges WHERE email = ?', 'founder@test.com')).toBe(1);
  });

  it('is idempotent: a second request does not duplicate the user or the audit entry', async () => {
    await requestOtp(app, 'founder@test.com');
    const res = await requestOtp(app, 'founder@test.com');
    expect(res.status).toBe(200);

    expect(await count(db.db, 'SELECT COUNT(*) AS n FROM users')).toBe(1);
    expect(await count(db.db, "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'user.founder_bootstrap'")).toBe(1);
  });

  it('does not promote an existing user who has the founder email', async () => {
    const now = new Date().toISOString();
    await db.db
      .prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
       VALUES ('usr_existing01', 'founder@test.com', 'Existing', 'CANDIDATE', 1, 'SUSPENDED', 'Asia/Kolkata', ?, ?)`,
      )
      .bind(now, now)
      .run();

    await requestOtp(app, 'founder@test.com');

    const user = await db.db.prepare('SELECT role, status FROM users WHERE email = ?').bind('founder@test.com').first();
    expect(user).toMatchObject({ role: 'CANDIDATE', status: 'SUSPENDED' });
    expect(await count(db.db, "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'user.founder_bootstrap'")).toBe(0);
  });

  it('returns a clean response when Resend rejects the send, and logs no address', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          name: 'validation_error',
          message: 'You can only send testing emails to your own email address (founder@test.com).',
        }),
        { status: 403 },
      ),
    );
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await requestOtp(app, 'founder@test.com');
      expect(res.status).toBe(200);
      expect(errSpy).toHaveBeenCalledTimes(1);
      const logged = String(errSpy.mock.calls[0]![0]);
      expect(logged).toContain('otp_email_failed');
      expect(logged).toContain('Resend API 403: validation_error');
      expect(logged).not.toContain('founder@test.com');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('still refuses a different unknown email under invite-only', async () => {
    const res = await requestOtp(app, 'stranger@test.com');
    expect(res.status).toBe(200); // generic response, no account enumeration

    expect(await count(db.db, 'SELECT COUNT(*) AS n FROM users')).toBe(0);
    expect(await count(db.db, 'SELECT COUNT(*) AS n FROM auth_challenges WHERE email = ?', 'stranger@test.com')).toBe(
      0,
    );
  });
});
