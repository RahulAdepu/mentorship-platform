/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from the wire */
/**
 * Performance changes against the real Worker and local D1 (docs/PERFORMANCE.md): keyset
 * pagination and json_each queries run on the D1 engine, the settings cache is refreshed by a
 * PATCH, and foreign keys stay enforced without the per-request PRAGMA.
 * Self-contained: it signs in the founder (bootstrapping if needed) and invites its own people.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Client, expectError, localSql, okData, signIn } from './helpers';

const FOUNDER = 'founder@e2e.test';
const STAFF = ['perf-staff1@e2e.test', 'perf-staff2@e2e.test'];

let founder: Client;
const staffIds: string[] = [];
const staffNames = ['Perf Staff One', 'Perf Staff Two'];

/** Every row of a list endpoint, following nextCursor with the given page size. */
async function allPages(client: Client, path: string, limit: number) {
  const rows: any[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 200; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await client.get(`${path}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    rows.push(...okData(res));
    expect(res.body.data.length).toBeLessThanOrEqual(limit);
    cursor = res.body.nextCursor;
    if (!cursor) return rows;
  }
  throw new Error('too many pages');
}

beforeAll(async () => {
  founder = await signIn(FOUNDER);
  const existing = okData(await founder.get('/api/users'));
  for (const [i, email] of STAFF.entries()) {
    let user = existing.find((u: any) => u.email === email);
    if (!user) {
      user = okData(
        await founder.post('/api/users/invite', { email, fullName: staffNames[i], role: 'INTERVIEWER' }),
        201,
      );
    }
    await signIn(email); // activates the account
    staffIds.push(user.id);
  }
});

describe('foreign keys without the per-request PRAGMA', () => {
  it('local D1 enforces them by default', async () => {
    expect(await localSql('PRAGMA foreign_keys')).toEqual([[1]]);
    await expect(
      localSql("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('perf-fk', 'usr_nobody', '2099-01-01')"),
    ).rejects.toThrow(/FOREIGN KEY/i);
  });
});

describe('settings cache', () => {
  it('a PATCH is visible to the next GET at once', async () => {
    const before = okData(await founder.get('/api/settings'));
    const next = before.bufferMinutes === 15 ? 20 : 15;
    try {
      expect(okData(await founder.patch('/api/settings', { bufferMinutes: next })).bufferMinutes).toBe(next);
      expect(okData(await founder.get('/api/settings')).bufferMinutes).toBe(next);
    } finally {
      okData(await founder.patch('/api/settings', { bufferMinutes: before.bufferMinutes }));
    }
    expect(okData(await founder.get('/api/settings')).bufferMinutes).toBe(before.bufferMinutes);
  });
});

describe('demos: attendee names in one query, interviewer filter in SQL', () => {
  const created: any[] = [];

  beforeAll(async () => {
    for (let i = 0; i < 3; i++) {
      const start = new Date(Date.now() + (10 + i) * 86_400_000).toISOString();
      const end = new Date(Date.now() + (10 + i) * 86_400_000 + 3_600_000).toISOString();
      const attendeeIds = i === 1 ? [staffIds[0]] : [staffIds[1]!, staffIds[0]!];
      created.push(
        okData(
          await founder.post('/api/ops/demos', {
            title: `Perf demo ${i}`,
            presenterId: i === 2 ? staffIds[1] : founder.user.id,
            startUtc: start,
            endUtc: end,
            attendeeIds,
          }),
          201,
        ),
      );
    }
  });

  it('returns attendee names in attendee order', () => {
    expect(created[0].attendeeNames).toEqual([staffNames[1], staffNames[0]]);
    expect(created[1].attendeeNames).toEqual([staffNames[0]]);
  });

  it('pages of 1 add up to the full list (admin)', async () => {
    const full = okData(await founder.get('/api/ops/demos'));
    expect(await allPages(founder, '/api/ops/demos', 1)).toEqual(full);
    for (const d of created) expect(full.find((x: any) => x.id === d.id)).toEqual(d);
  });

  it('an interviewer sees only demos they present or attend', async () => {
    const staff2 = await signIn(STAFF[1]!);
    const mine = okData(await staff2.get('/api/ops/demos')).map((d: any) => d.id);
    expect(mine).toContain(created[0].id); // attendee
    expect(mine).toContain(created[2].id); // presenter
    expect(mine).not.toContain(created[1].id);
    expect(await allPages(staff2, '/api/ops/demos', 1)).toEqual(okData(await staff2.get('/api/ops/demos')));
  });
});

describe('pagination on D1', () => {
  it.each(['/api/bookings', '/api/admin/waitlists', '/api/admin/switch-requests', '/api/evaluations'])(
    '%s: pages of 2 add up to the unpaginated list',
    async (path) => {
      const full = await founder.get(path);
      expect(full.body.nextCursor).toBeNull();
      expect(await allPages(founder, path, 2)).toEqual(okData(full));
    },
  );

  it('rejects a bad limit or cursor with 400', async () => {
    expectError(await founder.get('/api/bookings?limit=0'), 400, 'VALIDATION_ERROR');
    expectError(await founder.get('/api/bookings?limit=1001'), 400, 'VALIDATION_ERROR');
    expectError(await founder.get('/api/evaluations?cursor=nope'), 400, 'VALIDATION_ERROR');
  });
});
