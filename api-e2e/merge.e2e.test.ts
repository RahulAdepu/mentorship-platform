/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from the wire */
/**
 * Account merge (docs/ACCOUNT_MERGE.md) against the real Worker and local D1 (api-e2e/run.ps1):
 * a duplicate pair with bookings is merged, the clash is resolved by the rules, counters stay right,
 * and signing in with the old email lands on the kept account.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Client, expectError, okData, saturday, signIn } from './helpers';

const FOUNDER = 'founder@e2e.test';
const KEEP = 'merge-keep@e2e.test';
const DUP = 'merge-dup@e2e.test';
const CO = 'merge-cofounder@e2e.test';

let founder: Client;
let keep: Client;
let dup: Client;
const ids: Record<string, string> = {};
let date: string;
let dupSlotId: string;

beforeAll(async () => {
  founder = await signIn(FOUNDER);
  for (const [email, fullName, role] of [
    [KEEP, 'Mira Merge', 'CANDIDATE'],
    [DUP, 'Mira Merge Old', 'CANDIDATE'],
    [CO, 'Cora Cofounder', 'CO_FOUNDER'],
  ] as const) {
    ids[email] = okData(await founder.post('/api/users/invite', { email, fullName, role }), 201).id;
  }
  keep = await signIn(KEEP);
  dup = await signIn(DUP);

  // Each account books its own seat on a far-off Saturday.
  date = saturday(11);
  const generated = await founder.post('/api/slots/generate', { dateIst: date });
  const slots =
    generated.status === 200 ? generated.body.data : okData(await founder.get(`/api/slots?dateIst=${date}`));
  const open = slots.filter((s: any) => s.slotType === 'INTERVIEW' && s.status === 'OPEN');
  okData(await founder.post('/api/admin/bookings', { candidateId: ids[KEEP], slotId: open[0].id }), 201);
  okData(await founder.post('/api/admin/bookings', { candidateId: ids[DUP], slotId: open[1].id }), 201);
  dupSlotId = open[1].id;
});

const slotSeats = async (slotId: string) =>
  (okData(await founder.get(`/api/slots?dateIst=${date}`)) as any[]).find((s) => s.id === slotId);

describe('account merge end to end', () => {
  it('is Founder only', async () => {
    const co = await signIn(CO);
    expectError(await co.get(`/api/users/merge/preview?keep=${ids[KEEP]}&remove=${ids[DUP]}`), 403, 'FORBIDDEN');
  });

  it('previews the move and resolves the active-booking limit clash', async () => {
    const p = okData(await founder.get(`/api/users/merge/preview?keep=${ids[KEEP]}&remove=${ids[DUP]}`));
    expect(p.canMerge).toBe(true);
    expect(p.moves.find((m: any) => m.key === 'bookings.candidate_id')?.count).toBe(1);
    expect(p.conflicts.map((c: any) => c.kind)).toContain('BOOKING_LIMIT');
    expect(p.signInEmailsAfter).toEqual([KEEP, DUP]);
    expect(p.sessionsToRevoke).toBeGreaterThanOrEqual(1);
  });

  it('merges; the duplicate is signed out, its seat released and its old email signs in to the kept account', async () => {
    const before = await slotSeats(dupSlotId);
    const p = okData(await founder.get(`/api/users/merge/preview?keep=${ids[KEEP]}&remove=${ids[DUP]}`));
    expectError(
      await founder.post('/api/users/merge', {
        keepId: ids[KEEP],
        removeId: ids[DUP],
        confirmEmail: 'wrong@e2e.test',
        keepVersion: p.keep.version,
        removeVersion: p.remove.version,
      }),
      400,
      'VALIDATION_ERROR',
    );
    const result = okData(
      await founder.post('/api/users/merge', {
        keepId: ids[KEEP],
        removeId: ids[DUP],
        confirmEmail: DUP,
        keepVersion: p.keep.version,
        removeVersion: p.remove.version,
      }),
    );
    expect(result.signInEmails).toEqual([KEEP, DUP]);
    expect(result.keep.id).toBe(ids[KEEP]);

    // Old session of the duplicate no longer works; the kept account's session still does.
    expect((await dup.get('/api/me/profile')).status).toBeGreaterThanOrEqual(401);
    okData(await keep.get('/api/me/profile'));

    // The duplicate's booking (over the limit) was cancelled through the triggers: one seat freed.
    const after = await slotSeats(dupSlotId);
    expect(after.availableSeats).toBe(before.availableSeats + 1);

    // Signing in with the old address lands on the kept account.
    const again = await signIn(DUP);
    expect(again.user.id).toBe(ids[KEEP]);
    expect(again.user.email).toBe(KEEP);
  });

  it('hides the merged account from the Users list and refuses a second merge', async () => {
    const page = okData(await founder.get('/api/users/search?search=mira&pageSize=50'));
    expect(page.items.map((u: any) => u.id)).toEqual([ids[KEEP]]);
    const all = okData(await founder.get('/api/users/search?search=merge&pageSize=50&showMerged=1'));
    expect(all.items.find((u: any) => u.id === ids[DUP])?.mergedIntoId).toBe(ids[KEEP]);
    const p = okData(await founder.get(`/api/users/merge/preview?keep=${ids[KEEP]}&remove=${ids[DUP]}`));
    expect(p.blockers.map((b: any) => b.code)).toContain('ALREADY_MERGED');
    expectError(await founder.post('/api/users/invite', { email: DUP, fullName: 'X', role: 'CANDIDATE' }), 409);
    const audit = okData(await founder.get('/api/users/audit?action=users.merge'));
    const entries = Array.isArray(audit) ? audit : audit.items;
    expect(entries.filter((a: any) => a.action === 'users.merge').length).toBeGreaterThanOrEqual(2);
  });
});
