import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import {
  createTestApp,
  createTestDb,
  seedTestData,
  insertSession,
  authedRequest,
  getNextSaturday,
  TEST_IDS,
} from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const COFOUNDER_ID = 'usr_cofound0001';

type Body = { ok: boolean; data?: { status: string; role: string }; error?: { code: string; message: string } };

describe('admins cannot change their own status or role', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founder: string;
  let cofounder: string;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    await db.db
      .prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status) VALUES (?, 'co@test.com', 'Co Founder', 'CO_FOUNDER', 1, 'ACTIVE')`,
      )
      .bind(COFOUNDER_ID)
      .run();
    founder = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    cofounder = await insertSession(db.db, COFOUNDER_ID, SECRET);
  });
  afterAll(() => db.close());

  const patch = (token: string, path: string, body: unknown) =>
    app.request(authedRequest(path, token, { method: 'PATCH', body: JSON.stringify(body) }));

  async function userRow(id: string) {
    return db.db
      .prepare('SELECT role, status FROM users WHERE id = ?')
      .bind(id)
      .first<{ role: string; status: string }>();
  }

  it('refuses to suspend yourself (403) and leaves the account and session untouched', async () => {
    const res = await patch(cofounder, `/api/users/${COFOUNDER_ID}/status`, { status: 'SUSPENDED' });
    expect(res.status).toBe(403);
    const body = (await res.json()) as Body;
    expect(body.error).toMatchObject({ code: 'FORBIDDEN' });
    expect(body.error!.message).toMatch(/your own account/i);
    expect(await userRow(COFOUNDER_ID)).toEqual({ role: 'CO_FOUNDER', status: 'ACTIVE' });
    expect((await app.request(authedRequest('/api/users', cofounder))).status).toBe(200);
  });

  it('refuses to change your own role (403)', async () => {
    const res = await patch(cofounder, `/api/users/${COFOUNDER_ID}/role`, { role: 'INTERVIEWER' });
    expect(res.status).toBe(403);
    expect(((await res.json()) as Body).error!.message).toMatch(/your own role/i);
    // The only founder still gets the more specific 409 (unchanged behaviour).
    expect((await patch(founder, `/api/users/${TEST_IDS.FOUNDER_ID}/role`, { role: 'CO_FOUNDER' })).status).toBe(409);
    expect(await userRow(COFOUNDER_ID)).toEqual({ role: 'CO_FOUNDER', status: 'ACTIVE' });
  });

  it('still lets an admin change someone else', async () => {
    const res = await patch(founder, `/api/users/${COFOUNDER_ID}/status`, { status: 'SUSPENDED' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Body).data!.status).toBe('SUSPENDED');
    const back = await patch(founder, `/api/users/${COFOUNDER_ID}/status`, { status: 'ACTIVE' });
    expect(back.status).toBe(200);
    const role = await patch(founder, `/api/users/${TEST_IDS.INTERVIEWER_ID}/role`, { role: 'CO_FOUNDER' });
    expect(role.status).toBe(200);
  });

  it('audit summaries use the singular for one item', async () => {
    await db.db
      .prepare(
        `INSERT INTO bookings (id, slot_id, candidate_id, status, idempotency_key) VALUES ('bkg_one', 'slt_test000001', ?, 'CONFIRMED', 'idem_one')`,
      )
      .bind(TEST_IDS.CANDIDATE_ID)
      .run();
    const sat = getNextSaturday();
    const res = await app.request(
      authedRequest('/api/reports/export', founder, {
        method: 'POST',
        body: JSON.stringify({ fromDateIst: sat, toDateIst: sat, kind: 'bookings' }),
      }),
    );
    expect(res.status).toBe(200);
    const row = await db.db
      .prepare("SELECT summary FROM audit_logs WHERE action = 'reports.export' ORDER BY timestamp_utc DESC LIMIT 1")
      .first<{ summary: string }>();
    expect(row!.summary).toMatch(/^Exported 1 row \(/);
  });
});
