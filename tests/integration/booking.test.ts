import { describe, expect, it } from 'vitest';
import { getUpcomingSaturdaysIst } from '@/lib/scheduling';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';

async function loginAs(adapter: LocalDevAdapter, email: string) {
  const otp = await adapter.requestOtp({ email });
  if (!otp.ok || !otp.data.devPreviewCode) throw new Error(`OTP failed for ${email}`);
  const sess = await adapter.verifyOtp({
    email,
    code: otp.data.devPreviewCode,
    timezone: 'Asia/Kolkata',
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

describe('Phase 4 — Booking Concurrency, Breaks, Cutoffs & RBAC', () => {
  it('prevents overbooking under concurrent requests for a capacity-1 slot', async () => {
    const adapter = new LocalDevAdapter();
    const founder = await loginAs(adapter, 'founder@example.com');
    const c1 = await loginAs(adapter, 'candidate@example.com');
    const invited = await adapter.inviteUser(founder.token, {
      email: 'second.candidate@example.com',
      fullName: 'Second Candidate',
      role: 'CANDIDATE',
    });
    expect(invited.ok).toBe(true);
    const c2 = await loginAs(adapter, 'second.candidate@example.com');

    const sat = getUpcomingSaturdaysIst(3)[1]!;
    const slotsRes = await adapter.listSlots(founder.token, sat);
    expect(slotsRes.ok).toBe(true);
    if (!slotsRes.ok) return;
    const targetSlot = slotsRes.data.find((s) => s.slotType === 'INTERVIEW')!;

    // Shrink capacity to 1
    const capRes = await adapter.updateSlot(founder.token, {
      slotId: targetSlot.id,
      capacity: 1,
    });
    expect(capRes.ok).toBe(true);

    // Fire two concurrent booking requests for the same last seat
    const [r1, r2] = await Promise.all([
      adapter.createBooking(c1.token, { slotId: targetSlot.id, idempotencyKey: 'idem_c1' }),
      adapter.createBooking(c2.token, { slotId: targetSlot.id, idempotencyKey: 'idem_c2' }),
    ]);

    const successes = [r1, r2].filter((r) => r.ok);
    const failures = [r1, r2].filter((r) => !r.ok);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    if (failures[0] && !failures[0].ok) {
      expect(failures[0].error.code).toBe('SLOT_FULL');
    }
  });

  it('deduplicates retried booking calls via idempotencyKey and blocks panel break bookings', async () => {
    const adapter = new LocalDevAdapter();
    const candidate = await loginAs(adapter, 'candidate@example.com');
    const sat = getUpcomingSaturdaysIst(3)[1]!;
    const slotsRes = await adapter.listSlots(candidate.token, sat);
    expect(slotsRes.ok).toBe(true);
    if (!slotsRes.ok) return;

    const breakSlot = slotsRes.data.find((s) => s.slotType === 'BREAK')!;
    const openSlot = slotsRes.data.find((s) => s.slotType === 'INTERVIEW')!;

    // Cannot book a panel break
    const brkAttempt = await adapter.createBooking(candidate.token, {
      slotId: breakSlot.id,
      idempotencyKey: 'idem_brk',
    });
    expect(brkAttempt.ok).toBe(false);

    // Retry with same idempotencyKey returns the exact same booking ID
    const first = await adapter.createBooking(candidate.token, {
      slotId: openSlot.id,
      idempotencyKey: 'idem_retry_1',
    });
    const retry = await adapter.createBooking(candidate.token, {
      slotId: openSlot.id,
      idempotencyKey: 'idem_retry_1',
    });
    expect(first.ok).toBe(true);
    expect(retry.ok).toBe(true);
    if (first.ok && retry.ok) {
      expect(retry.data.id).toBe(first.data.id);
    }
  });

  it('enforces open/close toggle, break blocking, cancel reason, reschedule, and IDOR protection', async () => {
    const adapter = new LocalDevAdapter();
    const founder = await loginAs(adapter, 'founder@example.com');
    const c1 = await loginAs(adapter, 'candidate@example.com');
    await adapter.inviteUser(founder.token, {
      email: 'idor.candidate@example.com',
      fullName: 'Other Candidate',
      role: 'CANDIDATE',
    });
    const c2 = await loginAs(adapter, 'idor.candidate@example.com');

    const sat = getUpcomingSaturdaysIst(3)[1]!;
    const slotsRes = await adapter.listSlots(founder.token, sat);
    if (!slotsRes.ok) throw new Error('Expected slots');
    const [slotA, slotB] = slotsRes.data.filter((s) => s.slotType === 'INTERVIEW');

    // Admin closes bookings -> Candidate blocked
    await adapter.updateSettings(founder.token, { bookingsOpen: false });
    const closedAttempt = await adapter.createBooking(c1.token, {
      slotId: slotA!.id,
      idempotencyKey: 'idem_closed',
    });
    expect(closedAttempt.ok).toBe(false);
    if (!closedAttempt.ok) expect(closedAttempt.error.code).toBe('FORBIDDEN');

    // Admin re-opens bookings and blocks slotB as an ad-hoc break
    await adapter.updateSettings(founder.token, { bookingsOpen: true });
    const blockRes = await adapter.updateSlot(founder.token, {
      slotId: slotB!.id,
      status: 'BLOCKED',
    });
    expect(blockRes.ok).toBe(true);

    // Candidate books slotA
    const booked = await adapter.createBooking(c1.token, {
      slotId: slotA!.id,
      idempotencyKey: 'idem_ok_a',
    });
    expect(booked.ok).toBe(true);
    if (!booked.ok) return;

    // Candidate B cannot cancel Candidate A's booking (IDOR blocked)
    const idorCancel = await adapter.cancelBooking(c2.token, {
      bookingId: booked.data.id,
      reason: 'Trying someone else booking',
    });
    expect(idorCancel.ok).toBe(false);
    if (!idorCancel.ok) expect(idorCancel.error.code).toBe('FORBIDDEN');

    // Empty cancel reason rejected
    const badCancel = await adapter.cancelBooking(c1.token, {
      bookingId: booked.data.id,
      reason: 'no',
    });
    expect(badCancel.ok).toBe(false);

    // Admin unblocks slotB, Candidate A reschedules cleanly
    await adapter.updateSlot(founder.token, { slotId: slotB!.id, status: 'OPEN' });
    const resched = await adapter.rescheduleBooking(c1.token, {
      bookingId: booked.data.id,
      newSlotId: slotB!.id,
      reason: 'Work meeting moved',
      idempotencyKey: 'idem_resched',
    });
    expect(resched.ok).toBe(true);
    if (resched.ok) {
      expect(resched.data.slotId).toBe(slotB!.id);
      expect(resched.data.rescheduledFromId).toBe(booked.data.id);
    }
  });

  it('prevents Candidates and Interviewers from modifying schedule settings or slots', async () => {
    const adapter = new LocalDevAdapter();
    const candidate = await loginAs(adapter, 'candidate@example.com');
    const interviewer = await loginAs(adapter, 'interviewer@example.com');

    for (const actor of [candidate, interviewer]) {
      const sRes = await adapter.updateSettings(actor.token, { bookingsOpen: false });
      expect(sRes.ok).toBe(false);
      if (!sRes.ok) expect(sRes.error.code).toBe('FORBIDDEN');

      const gRes = await adapter.generateSaturdaySlots(actor.token, {
        dateIst: '2027-01-02',
      });
      expect(gRes.ok).toBe(false);
      if (!gRes.ok) expect(gRes.error.code).toBe('FORBIDDEN');
    }
  });
});
