import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp, createTestDb } from '../test-helpers';

describe('GET /health', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
  });
  afterAll(() => db.close());

  it('returns 200 with ok:true', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: { status: string } };
    expect(body.ok).toBe(true);
    expect(body.data.status).toBe('ok');
  });
});
