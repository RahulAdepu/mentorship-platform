import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authedRequest, createTestApp, createTestDb, insertSession, seedTestData, TEST_IDS } from '../test-helpers';
import { FakeR2 } from '../test-r2';
import type { BackupListDTO, BackupStartDTO } from '../../../shared/backups';

const SECRET = 'test-session-secret-at-least-32-chars';
const COFOUNDER = 'usr_cofound0001';

type Body<T> = { ok: boolean; data: T; error?: { code: string; message: string } };

let t: Awaited<ReturnType<typeof createTestDb>>;
let app: ReturnType<typeof createTestApp>;
let r2: FakeR2;
const tokens: Record<string, string> = {};

function call(who: string, method = 'GET', env: Record<string, unknown> = { BACKUPS: r2.asBucket() }) {
  return app.request(authedRequest('/api/ops/backups', tokens[who]!, { method }), undefined, env);
}
const json = async <T>(res: Response) => (await res.json()) as Body<T>;

beforeEach(async () => {
  t = await createTestDb();
  await seedTestData(t.db);
  await t.db
    .prepare(
      `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
       VALUES (?, 'cofounder@test.com', 'Co Founder', 'CO_FOUNDER', 1, 'ACTIVE', 'Asia/Kolkata', '2026-01-01', '2026-01-01')`,
    )
    .bind(COFOUNDER)
    .run();
  app = createTestApp(t.db);
  r2 = new FakeR2();
  tokens.founder = await insertSession(t.db, TEST_IDS.FOUNDER_ID, SECRET);
  tokens.cofounder = await insertSession(t.db, COFOUNDER, SECRET);
  tokens.interviewer = await insertSession(t.db, TEST_IDS.INTERVIEWER_ID, SECRET);
  tokens.candidate = await insertSession(t.db, TEST_IDS.CANDIDATE_ID, SECRET);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  t.close();
});

describe('GET /api/ops/backups', () => {
  it('admins see the list; interviewers and candidates are refused', async () => {
    for (const who of ['founder', 'cofounder']) {
      const res = await call(who);
      expect(res.status).toBe(200);
      const body = await json<BackupListDTO>(res);
      expect(body.data).toMatchObject({ configured: true, environment: 'test', backups: [], current: null });
    }
    for (const who of ['interviewer', 'candidate']) expect((await call(who)).status).toBe(403);
  });

  it('says "not configured" without a BACKUPS binding', async () => {
    const res = await call('founder', 'GET', {});
    expect((await json<BackupListDTO>(res)).data).toMatchObject({ configured: false, backups: [] });
  });
});

describe('POST /api/ops/backups', () => {
  it('only the Founder can start one; it is audited CRITICAL and finishes for a small database', async () => {
    for (const who of ['cofounder', 'interviewer', 'candidate']) expect((await call(who, 'POST')).status).toBe(403);
    expect(r2.keys()).toEqual([]);

    const res = await call('founder', 'POST');
    expect(res.status).toBe(201);
    const body = await json<BackupStartDTO>(res);
    expect(body.data).toMatchObject({ status: 'DONE', finished: true });
    expect(r2.keys().some((k) => k.endsWith(`${body.data.id}/manifest.json`))).toBe(true);

    const audit = await t.db
      .prepare(`SELECT actor_id, severity FROM audit_logs WHERE action = 'ops.backupManual'`)
      .first<{ actor_id: string; severity: string }>();
    expect(audit).toEqual({ actor_id: TEST_IDS.FOUNDER_ID, severity: 'CRITICAL' });

    const list = await json<BackupListDTO>(await call('cofounder'));
    expect(list.data.backups).toHaveLength(1);
    expect(list.data.backups[0]).toMatchObject({ id: body.data.id, status: 'COMPLETE', trigger: 'manual' });
    expect(list.data.current).toMatchObject({ status: 'DONE', startedByName: 'Test Founder' });
  });

  it('is rate-limited: a second run within the cooldown gets 429', async () => {
    expect((await call('founder', 'POST')).status).toBe(201);
    const again = await call('founder', 'POST');
    expect(again.status).toBe(429);
    expect((await json(again)).error?.code).toBe('RATE_LIMITED');
  });

  it('refuses while a backup is running, and without a bucket', async () => {
    // A run left RUNNING (e.g. a large database between cron steps).
    await t.db
      .prepare(`INSERT INTO system_settings (key, value, updated_by) VALUES ('backupState', ?, 'system')`)
      .bind(
        JSON.stringify({
          v: 1,
          id: '2026-12-27T0400Z',
          status: 'RUNNING',
          startedAt: '2020-01-01T00:00:00Z',
          trigger: 'scheduled',
          tables: [],
          rowCounts: {},
          tableIndex: 0,
          leaseUntil: '2999-01-01T00:00:00Z',
        }),
      )
      .run();
    const busy = await call('founder', 'POST');
    expect(busy.status).toBe(409);
    expect((await json(busy)).error?.message).toMatch(/already running/);

    const none = await call('founder', 'POST', {});
    expect(none.status).toBe(409);
    expect((await json(none)).error?.message).toMatch(/not configured/);
  });

  it('a malformed encryption key is reported, nothing is written', async () => {
    const res = await call('founder', 'POST', { BACKUPS: r2.asBucket(), BACKUP_ENCRYPTION_KEY: 'nope' });
    expect(res.status).toBe(502);
    expect((await json(res)).error?.message).toMatch(/BACKUP_ENCRYPTION_KEY/);
    expect(r2.keys()).toEqual([]);
  });
});
