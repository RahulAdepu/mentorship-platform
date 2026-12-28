import { describe, expect, it } from 'vitest';
import { getUpcomingSaturdaysIst } from '@/lib/scheduling';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';

async function loginAs(adapter: LocalDevAdapter, email: string) {
  const otp = await adapter.requestOtp({ email });
  if (!otp.ok || !otp.data.devPreviewCode) throw new Error(`OTP failed for ${email}`);
  const sess = await adapter.verifyOtp({
    email,
    code: otp.data.devPreviewCode,
    timezone: 'America/New_York',
  });
  if (!sess.ok) throw new Error(`Verify failed for ${email}`);
  // Candidates choose a username before booking (docs/USERNAMES.md).
  if (sess.data.user.role === 'CANDIDATE' && !sess.data.user.username) {
    const named = await adapter.setUsername(
      sess.data.token,
      email
        .split('@')[0]!
        .replace(/[^A-Za-z0-9_]/g, '_')
        .slice(0, 15),
    );
    if (!named.ok) throw new Error(`Username failed for ${email}`);
  }
  return sess.data;
}

describe('Phase 5 — Candidate Portal Privacy, Waitlist & Slot-Switch Requests', () => {
  it('returns ONLY published evaluations and strictly strips privateNotes and drafts', async () => {
    const adapter = new LocalDevAdapter();
    const candidate = await loginAs(adapter, 'candidate@example.com');

    const res = await adapter.listMyPublishedResults(candidate.token);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Seed has 1 published + 1 draft -> ONLY the published record must be returned
    expect(res.data).toHaveLength(1);
    const serialized = JSON.stringify(res.data);
    expect(serialized).not.toContain('CONFIDENTIAL_INTERNAL_NOTE_MUST_NEVER_LEAK');
    expect(serialized).not.toContain('UNPUBLISHED_DRAFT_SECRET_DO_NOT_EXPOSE');
    expect(serialized).not.toContain('privateNotes');
    expect(res.data[0]!.outcome).toBe('YES');
  });

  it('enforces FIFO waitlist rules, Saturday-only validation, duplicate prevention, and IDOR blocks', async () => {
    const adapter = new LocalDevAdapter();
    const founder = await loginAs(adapter, 'founder@example.com');
    const c1 = await loginAs(adapter, 'candidate@example.com');
    await adapter.inviteUser(founder.token, {
      email: 'waitlist.two@example.com',
      fullName: 'Waitlist Two',
      role: 'CANDIDATE',
    });
    const c2 = await loginAs(adapter, 'waitlist.two@example.com');

    // Non-Saturday rejected
    const badDay = await adapter.joinWaitlist(c1.token, { targetDateIst: '2026-12-25' });
    expect(badDay.ok).toBe(false);
    if (!badDay.ok) expect(badDay.error.code).toBe('VALIDATION_ERROR');

    const sat = getUpcomingSaturdaysIst(3)[1]!;
    const w1 = await adapter.joinWaitlist(c1.token, { targetDateIst: sat });
    expect(w1.ok).toBe(true);
    if (!w1.ok) return;
    expect(w1.data.position).toBe(1);

    // Duplicate join rejected
    const dup = await adapter.joinWaitlist(c1.token, { targetDateIst: sat });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.code).toBe('CONFLICT');

    // Second candidate gets FIFO position #2
    const w2 = await adapter.joinWaitlist(c2.token, { targetDateIst: sat });
    expect(w2.ok).toBe(true);
    if (w2.ok) expect(w2.data.position).toBe(2);

    // Cross-candidate IDOR leave blocked
    const idor = await adapter.leaveWaitlist(c2.token, w1.data.id);
    expect(idor.ok).toBe(false);
    if (!idor.ok) expect(idor.error.code).toBe('FORBIDDEN');

    // Owner can leave cleanly
    const left = await adapter.leaveWaitlist(c1.token, w1.data.id);
    expect(left.ok).toBe(true);
    if (left.ok) expect(left.data.status).toBe('CANCELLED');
  });

  it('manages slot-switch requests with ownership, duplicate guard, and cancellation', async () => {
    const adapter = new LocalDevAdapter();
    const founder = await loginAs(adapter, 'founder@example.com');
    const c1 = await loginAs(adapter, 'candidate@example.com');
    await adapter.inviteUser(founder.token, {
      email: 'switch.other@example.com',
      fullName: 'Switch Other',
      role: 'CANDIDATE',
    });
    const c2 = await loginAs(adapter, 'switch.other@example.com');

    const sat = getUpcomingSaturdaysIst(3)[1]!;
    const slotsRes = await adapter.listSlots(c1.token, sat);
    if (!slotsRes.ok) throw new Error('Expected slots');
    const [slotA, slotB] = slotsRes.data.filter((s) => s.slotType === 'INTERVIEW');

    const booked = await adapter.createBooking(c1.token, {
      slotId: slotA!.id,
      idempotencyKey: 'sw_bkg_1',
    });
    if (!booked.ok) throw new Error('Expected booking');

    // Candidate B cannot request switch for Candidate A's booking
    const idorReq = await adapter.createSwitchRequest(c2.token, {
      requesterBookingId: booked.data.id,
      targetSlotId: slotB!.id,
      reason: 'Attempting IDOR switch',
    });
    expect(idorReq.ok).toBe(false);
    if (!idorReq.ok) expect(idorReq.error.code).toBe('FORBIDDEN');

    // Valid switch request
    const created = await adapter.createSwitchRequest(c1.token, {
      requesterBookingId: booked.data.id,
      targetSlotId: slotB!.id,
      reason: 'Prefer afternoon slot',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Duplicate open switch request rejected
    const dup = await adapter.createSwitchRequest(c1.token, {
      requesterBookingId: booked.data.id,
      targetSlotId: slotB!.id,
      reason: 'Second attempt',
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.code).toBe('CONFLICT');

    // Owner cancels cleanly
    const cancelled = await adapter.cancelSwitchRequest(c1.token, created.data.id);
    expect(cancelled.ok).toBe(true);
    if (cancelled.ok) expect(cancelled.data.status).toBe('CANCELLED');
  });
});
