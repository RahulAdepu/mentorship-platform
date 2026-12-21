import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import {
  createTestApp,
  createTestDb,
  seedTestData,
  insertSession,
  authedRequest,
  TEST_IDS,
  getNextSaturday,
} from '../test-helpers';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

describe('Slots routes', () => {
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

  describe('GET /api/slots', () => {
    it('returns slot list', async () => {
      const nextSat = getNextSaturday();
      const res = await app.request(authedRequest(`/api/slots?dateIst=${nextSat}`, candidateToken));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: Array<{ id: string; dateIst: string }> };
      expect(body.ok).toBe(true);
      expect(body.data.length).toBeGreaterThanOrEqual(2);
      expect(body.data[0]!.dateIst).toBe(nextSat);
    });
  });

  describe('POST /api/slots/generate', () => {
    it('generates Saturday slots', async () => {
      // Pick a future Saturday that doesn't have slots yet
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 14);
      while (d.getUTCDay() !== 6) d.setUTCDate(d.getUTCDate() + 1);
      const futureSat = d.toISOString().slice(0, 10);

      const res = await app.request(
        authedRequest('/api/slots/generate', founderToken, {
          method: 'POST',
          body: JSON.stringify({ dateIst: futureSat }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; data: Array<{ slotType: string; label: string }> };
      expect(body.ok).toBe(true);
      expect(body.data.length).toBeGreaterThan(0);

      const interviews = body.data.filter((s) => s.slotType === 'INTERVIEW');
      const breaks = body.data.filter((s) => s.slotType === 'BREAK');
      expect(interviews.length).toBeGreaterThan(0);
      expect(breaks.length).toBeGreaterThan(0);
    });

    it('rejects non-Saturday dates', async () => {
      // Find a weekday
      const d = new Date();
      while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
      const weekday = d.toISOString().slice(0, 10);

      const res = await app.request(
        authedRequest('/api/slots/generate', founderToken, {
          method: 'POST',
          body: JSON.stringify({ dateIst: weekday }),
        }),
      );
      expect(res.status).toBe(400);
    });

    it('denies CANDIDATE from generating slots', async () => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 21);
      while (d.getUTCDay() !== 6) d.setUTCDate(d.getUTCDate() + 1);

      const res = await app.request(
        authedRequest('/api/slots/generate', candidateToken, {
          method: 'POST',
          body: JSON.stringify({ dateIst: d.toISOString().slice(0, 10) }),
        }),
      );
      expect(res.status).toBe(403);
    });
  });
});
