// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getUpcomingSaturdaysIst } from '@/lib/scheduling';
import { istMinuteOfDay } from '../../shared/slot-edit';
import { usernameTooSoonMessage } from '../../shared/username';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';
import { DEFAULT_PLATFORM_SETTINGS } from '@/services/schema';
import type { ApiAdapter, ApiResult } from '@/services/contract';
import type { Role } from '@/types/domain';

const START = new Date('2027-01-04T06:00:00Z'); // a Monday
const DAY = 86_400_000;

function ok<T>(res: ApiResult<T>): T {
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.data;
}
const code = (res: ApiResult<unknown>) => (res.ok ? 'OK' : res.error.code);

/** Contract behaviour of the in-browser demo adapter (the Worker has its own suites in api/ and api-e2e/). */
describe('API contract: local backend', () => {
  let api: ApiAdapter;
  let founder: string;
  let saturday: string;

  async function login(email: string): Promise<string> {
    const otp = ok(await api.requestOtp({ email }));
    return ok(await api.verifyOtp({ email, code: otp.devPreviewCode!, timezone: 'Asia/Kolkata' })).token;
  }

  async function person(name: string, role: Role) {
    const email = `${name}@people.example.com`;
    const user = ok(await api.inviteUser(founder, { email, fullName: `${name} Person`, role }));
    const token = await login(email);
    // Candidates choose a username before booking (docs/USERNAMES.md).
    if (role === 'CANDIDATE') ok(await api.setUsername(token, name));
    return { id: user.id, email, token };
  }

  const interviews = async (date = saturday) =>
    ok(await api.listSlots(founder, date)).filter((s) => s.slotType === 'INTERVIEW');

  /** A slot left with several seats from before the one-seat rule (the API no longer allows making one). */
  const legacySeats = (slotId: string, seats: number) => {
    (api as unknown as { slots: Map<string, { capacity: number }> }).slots.get(slotId)!.capacity = seats;
  };

  const book = async (token: string, slotId: string, key = `key-${slotId}`) =>
    ok(await api.createBooking(token, { slotId, topicNote: 'React', idempotencyKey: key }));

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    api = new LocalDevAdapter();
    founder = await login('founder@example.com');
    saturday = getUpcomingSaturdaysIst(4)[3]!; // beyond the dates the local adapter seeds
    ok(await api.generateSaturdaySlots(founder, { dateIst: saturday }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('regenerates a Saturday without duplicating slots, and only when asked to replace', async () => {
    const before = ok(await api.listSlots(founder, saturday));
    expect(code(await api.generateSaturdaySlots(founder, { dateIst: saturday }))).toBe('CONFLICT');
    ok(await api.generateSaturdaySlots(founder, { dateIst: saturday, replaceOpenUnbooked: true }));
    const after = ok(await api.listSlots(founder, saturday));
    expect(after).toHaveLength(before.length);
    expect(after.map((s) => s.startUtc)).toEqual(before.map((s) => s.startUtc));
    expect(after[0]!.dateIst).toBe(saturday);
  });

  it('keeps history readable after its slot is regenerated away', async () => {
    const cand = await person('asha', 'CANDIDATE');
    const booking = await book(cand.token, (await interviews())[0]!.id);
    ok(await api.cancelBooking(cand.token, { bookingId: booking.id, reason: 'Travelling' }));
    ok(await api.generateSaturdaySlots(founder, { dateIst: saturday, replaceOpenUnbooked: true }));
    const [mine] = ok(await api.listMyBookings(cand.token));
    expect(mine).toMatchObject({ status: 'CANCELLED', slotDateIst: saturday });
  });

  it('saves closed bookings and the rubric, and rejects bad settings', async () => {
    const cand = await person('asha', 'CANDIDATE');
    const slot = (await interviews())[0]!;
    expect(ok(await api.updateSettings(founder, { bookingsOpen: false })).bookingsOpen).toBe(false);
    expect(ok(await api.getSettings(founder)).bookingsOpen).toBe(false);
    expect(code(await api.createBooking(cand.token, { slotId: slot.id, idempotencyKey: 'k' }))).toBe('FORBIDDEN');

    const rubric = [{ id: 'design', label: 'System design', maxScore: 10 }];
    expect(ok(await api.updateSettings(founder, { defaultRubric: rubric })).defaultRubric).toEqual(rubric);
    for (const bad of [
      { defaultRubric: [] },
      { defaultRubric: [{ id: 'x y', label: 'Bad id', maxScore: 5 }] },
      { defaultRubric: [...rubric, ...rubric] },
      { windowStartHourIst: 20, windowEndHourIst: 9 },
      { bufferMinutes: -5 },
      { defaultCapacityPerSlot: 0 },
    ]) {
      expect(code(await api.updateSettings(founder, bad))).toBe('VALIDATION_ERROR');
    }
    expect(code(await api.updateSettings(cand.token, { bookingsOpen: true }))).toBe('FORBIDDEN');
  });

  it('starts with the same default settings as the frontend', async () => {
    expect(ok(await api.getSettings(founder))).toEqual(DEFAULT_PLATFORM_SETTINGS);
  });

  it('refuses to cancel or shrink a slot under its bookings', async () => {
    const cand = await person('asha', 'CANDIDATE');
    const slot = (await interviews())[0]!;
    await book(cand.token, slot.id);
    expect(code(await api.updateSlot(founder, { slotId: slot.id, status: 'CANCELLED' }))).toBe('CONFLICT');
    expect(code(await api.updateSlot(founder, { slotId: slot.id, capacity: 0 }))).not.toBe('OK');
    expect(ok(await api.updateSlot(founder, { slotId: slot.id, capacity: 1 })).status).toBe('FULL');
  });

  it('shows who holds a booked slot by @username only', async () => {
    const [asha, bilal] = [await person('asha', 'CANDIDATE'), await person('bilal', 'CANDIDATE')];
    const slot = (await interviews())[0]!;
    expect(slot).toMatchObject({ holderName: null, heldByMe: false });
    await book(asha.token, slot.id);
    const seenBy = async (token: string) => ok(await api.listSlots(token, saturday)).find((s) => s.id === slot.id)!;
    expect(await seenBy(bilal.token)).toMatchObject({ holderName: '@asha', heldByMe: false });
    expect(await seenBy(asha.token)).toMatchObject({ holderName: '@asha', heldByMe: true });
    expect(JSON.stringify(await seenBy(bilal.token))).not.toContain(asha.id);
    expect(JSON.stringify(await seenBy(bilal.token))).not.toContain('Person');
  });

  it('seats exactly one candidate per slot', async () => {
    const slot = (await interviews())[0]!;
    for (const res of [
      await api.updateSlot(founder, { slotId: slot.id, capacity: 2 }),
      await api.updateSettings(founder, { defaultCapacityPerSlot: 2 }),
    ]) {
      expect(res.ok ? 'OK' : res.error).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'Each slot seats one candidate.',
      });
    }
    expect(ok(await api.updateSlot(founder, { slotId: slot.id, capacity: 1 })).capacity).toBe(1);
  });

  it('shrinks a legacy two-seat slot to one seat when a booking is released', async () => {
    const [a, b, c] = [
      await person('asha', 'CANDIDATE'),
      await person('bilal', 'CANDIDATE'),
      await person('chen', 'CANDIDATE'),
    ];
    const slot = (await interviews())[0]!;
    legacySeats(slot.id, 2);
    const first = await book(a.token, slot.id);
    await book(b.token, slot.id, 'key-b');
    ok(await api.cancelBooking(a.token, { bookingId: first.id, reason: 'Travelling' }));
    expect((await interviews())[0]).toMatchObject({ capacity: 1, bookedCount: 1, status: 'FULL' });
    expect(code(await api.createBooking(c.token, { slotId: slot.id, idempotencyKey: 'key-c' }))).toBe('SLOT_FULL');
  });

  it('edits the time of an unbooked slot only (demo mirror of PATCH /api/slots/:id)', async () => {
    const cand = await person('asha', 'CANDIDATE');
    const [free, taken, neighbour] = await interviews();
    await book(cand.token, taken!.id);
    // Moved to 5:00 AM IST, before the template window, so nothing overlaps.
    const moved = ok(await api.updateSlot(founder, { slotId: free!.id, startMinuteIst: 5 * 60, durationMin: 45 }));
    expect(moved).toMatchObject({ durationMin: 45, label: free!.label });
    expect(new Date(moved.endUtc).getTime() - new Date(moved.startUtc).getTime()).toBe(45 * 60_000);
    expect(moved.bookingDeadlineUtc < moved.startUtc).toBe(true);
    // A booked slot cannot move; an overlap names the clash; bad input is a validation error.
    expect(code(await api.updateSlot(founder, { slotId: taken!.id, startMinuteIst: 5 * 60 }))).toBe('CONFLICT');
    expect(code(await api.updateSlot(founder, { slotId: free!.id, startMinuteIst: 5 * 60 + 1 }))).toBe(
      'VALIDATION_ERROR',
    );
    const clash = await api.updateSlot(founder, {
      slotId: free!.id,
      startMinuteIst: istMinuteOfDay(neighbour!.startUtc),
    });
    expect(clash.ok ? 'OK' : clash.error.message).toContain(`overlaps ${neighbour!.label}`);
    expect(code(await api.updateSlot(cand.token, { slotId: free!.id, startMinuteIst: 5 * 60 + 5 }))).toBe('FORBIDDEN');
  });

  it('returns the same booking when a booking or reschedule request is retried', async () => {
    const cand = await person('asha', 'CANDIDATE');
    const [a, b] = await interviews();
    const first = await book(cand.token, a!.id, 'one');
    expect((await book(cand.token, a!.id, 'one')).id).toBe(first.id);
    const move = { bookingId: first.id, newSlotId: b!.id, reason: 'Clash', idempotencyKey: 'two' };
    const moved = ok(await api.rescheduleBooking(cand.token, move));
    expect(ok(await api.rescheduleBooking(cand.token, move)).id).toBe(moved.id);
    const slots = await interviews();
    expect(slots.find((s) => s.id === a!.id)!.bookedCount).toBe(0);
    expect(slots.find((s) => s.id === b!.id)!.bookedCount).toBe(1);
  });

  it('lets admins book for a candidate and assign interviewers without double-booking them', async () => {
    const [c1, c2] = [await person('asha', 'CANDIDATE'), await person('bilal', 'CANDIDATE')];
    const staff = await person('ines', 'INTERVIEWER');
    const [slot, later] = await interviews();
    legacySeats(slot!.id, 2); // two candidates share it here
    ok(await api.updateSettings(founder, { autoAssignInterviewers: false })); // manual assignment is under test here

    expect(code(await api.createManualBooking(c1.token, { candidateId: c1.id, slotId: slot!.id }))).toBe('FORBIDDEN');
    expect(code(await api.createManualBooking(founder, { candidateId: staff.id, slotId: slot!.id }))).toBe(
      'VALIDATION_ERROR',
    );
    const b1 = ok(await api.createManualBooking(founder, { candidateId: c1.id, slotId: slot!.id, topicNote: '3-4' }));
    expect(b1).toMatchObject({ candidateEmail: c1.email, interviewerId: null, topicNote: '3-4' });
    expect(code(await api.createManualBooking(founder, { candidateId: c1.id, slotId: later!.id }))).toBe(
      'DUPLICATE_BOOKING',
    );
    const b2 = ok(await api.createManualBooking(founder, { candidateId: c2.id, slotId: slot!.id }));

    const assigned = ok(await api.assignInterviewer(founder, { bookingId: b1.id, interviewerId: staff.id }));
    expect(assigned.interviewerName).toBe('ines Person');
    expect(code(await api.assignInterviewer(founder, { bookingId: b2.id, interviewerId: staff.id }))).toBe('CONFLICT');
    expect(code(await api.assignInterviewer(founder, { bookingId: b2.id, interviewerId: c1.id }))).toBe(
      'VALIDATION_ERROR',
    );

    expect(ok(await api.listAssignedBookings(staff.token)).map((b) => b.id)).toEqual([b1.id]);
    const own = ok(await api.listMyBookings(c1.token))[0]!;
    expect(own).not.toHaveProperty('interviewerId');
    expect(own).not.toHaveProperty('candidateEmail');
    expect(
      ok(await api.assignInterviewer(founder, { bookingId: b1.id, interviewerId: null })).interviewerId,
    ).toBeNull();
  });

  it('assigns a free interviewer to a new booking automatically, and leaves it blank when nobody is free', async () => {
    const [c1, c2, c3] = [
      await person('kiran', 'CANDIDATE'),
      await person('lena', 'CANDIDATE'),
      await person('mona', 'CANDIDATE'),
    ];
    await person('omar', 'INTERVIEWER'); // demo mode also has one seeded interviewer: two in total
    const [slot] = await interviews();
    legacySeats(slot!.id, 3);

    // Three bookings at the same time, two interviewers: two different people, then nobody is free.
    const first = ok(await api.createManualBooking(founder, { candidateId: c1.id, slotId: slot!.id }));
    const second = ok(await api.createManualBooking(founder, { candidateId: c2.id, slotId: slot!.id }));
    const third = ok(await api.createManualBooking(founder, { candidateId: c3.id, slotId: slot!.id }));
    expect(first.interviewerId).toBeTruthy();
    expect(second.interviewerId).toBeTruthy();
    expect(second.interviewerId).not.toBe(first.interviewerId);
    expect(third.interviewerId).toBeNull();
  });

  it('runs the waitlist from joining to conversion, with live positions and offer expiry', async () => {
    const people = [
      await person('asha', 'CANDIDATE'),
      await person('bilal', 'CANDIDATE'),
      await person('chen', 'CANDIDATE'),
    ];
    const entries = [];
    for (const p of people) entries.push(ok(await api.joinWaitlist(p.token, { targetDateIst: saturday })));
    expect(entries.map((e) => e.position)).toEqual([1, 2, 3]);
    expect(code(await api.joinWaitlist(people[0]!.token, { targetDateIst: saturday }))).toBe('CONFLICT');
    expect(code(await api.leaveWaitlist(people[1]!.token, entries[0]!.id))).toBe('FORBIDDEN');
    ok(await api.leaveWaitlist(people[0]!.token, entries[0]!.id));
    expect(ok(await api.listMyWaitlists(people[2]!.token))[0]!.position).toBe(2);

    const offer = ok(await api.updateWaitlistStatus(founder, { waitlistId: entries[1]!.id, status: 'OFFERED' }));
    expect(Date.parse(offer.offerExpiresAt!) - Date.now()).toBe(DAY);
    expect(offer.candidateName).toBe('bilal Person');
    expect(code(await api.updateWaitlistStatus(founder, { waitlistId: entries[1]!.id, status: 'CONVERTED' }))).toBe(
      'CONFLICT',
    );

    // Booking that date converts the entry on its own.
    await book(people[1]!.token, (await interviews())[0]!.id);
    ok(await api.updateWaitlistStatus(founder, { waitlistId: entries[2]!.id, status: 'OFFERED' }));
    const statusOf = async (id: string) => ok(await api.listAllWaitlists(founder)).find((w) => w.id === id)!.status;
    expect(await statusOf(entries[1]!.id)).toBe('CONVERTED');

    vi.setSystemTime(Date.now() + DAY + 1000);
    founder = await login('founder@example.com');
    expect(await statusOf(entries[2]!.id)).toBe('EXPIRED');
  });

  it('approves and rejects slot switches', async () => {
    const cand = await person('asha', 'CANDIDATE');
    const other = await person('bilal', 'CANDIDATE');
    const [from, to] = await interviews();
    const booking = await book(cand.token, from!.id);
    const ask = { requesterBookingId: booking.id, targetSlotId: to!.id, reason: 'Exam that morning' };
    expect(code(await api.createSwitchRequest(other.token, ask))).toBe('FORBIDDEN');

    const first = ok(await api.createSwitchRequest(cand.token, ask));
    expect(code(await api.createSwitchRequest(cand.token, ask))).toBe('CONFLICT');
    expect(code(await api.reviewSwitchRequest(founder, { switchRequestId: first.id, decision: 'REJECT' }))).toBe(
      'VALIDATION_ERROR',
    );
    ok(
      await api.reviewSwitchRequest(founder, {
        switchRequestId: first.id,
        decision: 'REJECT',
        reviewNote: 'Panel is full',
      }),
    );
    expect(ok(await api.listMySwitchRequests(cand.token))[0]).toMatchObject({
      status: 'REJECTED',
      reviewNote: 'Panel is full',
    });

    const second = ok(await api.createSwitchRequest(cand.token, ask));
    ok(await api.cancelSwitchRequest(cand.token, second.id));
    const third = ok(await api.createSwitchRequest(cand.token, ask));
    const done = ok(await api.reviewSwitchRequest(founder, { switchRequestId: third.id, decision: 'APPROVE' }));
    expect(done).toMatchObject({ status: 'APPROVED', requesterName: 'asha Person' });
    const active = ok(await api.listMyBookings(cand.token)).filter((b) => b.status === 'CONFIRMED');
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ slotId: to!.id, rescheduledFromId: booking.id, topicNote: 'React' });
    expect(code(await api.reviewSwitchRequest(founder, { switchRequestId: third.id, decision: 'APPROVE' }))).toBe(
      'CONFLICT',
    );
  });

  it('leaves a switch request open when its target has filled up', async () => {
    const [c1, c2] = [await person('asha', 'CANDIDATE'), await person('bilal', 'CANDIDATE')];
    const [from, to] = await interviews();
    const booking = await book(c1.token, from!.id);
    const req = ok(
      await api.createSwitchRequest(c1.token, { requesterBookingId: booking.id, targetSlotId: to!.id, reason: 'Exam' }),
    );
    ok(await api.updateSlot(founder, { slotId: to!.id, capacity: 1 }));
    await book(c2.token, to!.id);
    expect(code(await api.reviewSwitchRequest(founder, { switchRequestId: req.id, decision: 'APPROVE' }))).toBe(
      'SLOT_FULL',
    );
    expect(ok(await api.listMySwitchRequests(c1.token))[0]!.status).toBe('PENDING');
    expect(ok(await api.listMyBookings(c1.token))[0]!.status).toBe('CONFIRMED');
  });

  it('scores an interview, publishes it, and never shows private notes to the candidate', async () => {
    const cand = await person('asha', 'CANDIDATE');
    const staff = await person('ines', 'INTERVIEWER');
    const outsider = await person('omar', 'INTERVIEWER');
    const slot = (await interviews())[0]!;
    const booking = await book(cand.token, slot.id);
    ok(await api.assignInterviewer(founder, { bookingId: booking.id, interviewerId: staff.id }));

    const rubric = ok(await api.getSettings(founder)).defaultRubric;
    const card = {
      bookingId: booking.id,
      scores: rubric.map((c) => ({ criterionId: c.id, score: 4 })),
      outcome: 'YES' as const,
      privateNotes: 'SECRET-NOTE',
      candidateFeedback: 'Clear thinking.\nPractise graphs.',
    };
    expect(code(await api.saveEvaluation(staff.token, card))).toBe('CONFLICT'); // not started
    expect(code(await api.markAttendance(staff.token, { bookingId: booking.id, attendance: 'PRESENT' }))).toBe(
      'CONFLICT',
    );

    vi.setSystemTime(Date.parse(slot.endUtc) + 60_000);
    founder = await login('founder@example.com');
    for (const p of [cand, staff, outsider]) p.token = await login(p.email);

    expect(code(await api.saveEvaluation(outsider.token, card))).toBe('FORBIDDEN');
    expect(code(await api.saveEvaluation(cand.token, card))).toBe('FORBIDDEN');
    expect(code(await api.saveEvaluation(staff.token, { ...card, scores: card.scores.slice(1) }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(
      code(await api.saveEvaluation(staff.token, { ...card, scores: card.scores.map((s) => ({ ...s, score: 6 })) })),
    ).toBe('VALIDATION_ERROR');

    expect(ok(await api.markAttendance(staff.token, { bookingId: booking.id, attendance: 'LATE' }))).toMatchObject({
      attendance: 'LATE',
      status: 'COMPLETED',
    });
    const saved = ok(await api.saveEvaluation(staff.token, card));
    expect(saved).toMatchObject({
      overallScore: 4,
      privateNotes: 'SECRET-NOTE',
      candidateName: 'asha Person',
      isPublished: false,
    });
    expect(saved.candidateFeedback).toBe(card.candidateFeedback);
    expect(ok(await api.saveEvaluation(staff.token, { ...card, outcome: 'MAYBE' })).id).toBe(saved.id);
    expect(code(await api.markAttendance(staff.token, { bookingId: booking.id, attendance: 'NO_SHOW' }))).toBe(
      'CONFLICT',
    );
    expect(ok(await api.listAssignedBookings(staff.token))[0]!.attendance).toBe('LATE');

    expect(ok(await api.listMyPublishedResults(cand.token))).toEqual([]);
    expect(code(await api.publishEvaluation(staff.token, { evaluationId: saved.id, publish: true }))).toBe('FORBIDDEN');
    ok(await api.publishEvaluation(founder, { evaluationId: saved.id, publish: true }));
    const results = await api.listMyPublishedResults(cand.token);
    expect(ok(results)[0]).toMatchObject({ outcome: 'MAYBE', slotDateIst: saturday });
    expect(JSON.stringify(results)).not.toContain('SECRET-NOTE');
    expect(code(await api.saveEvaluation(staff.token, card))).toBe('CONFLICT');

    expect(ok(await api.listEvaluations(outsider.token))).toEqual([]);
    expect(code(await api.listEvaluations(cand.token))).toBe('FORBIDDEN');

    const exported = ok(
      await api.exportReport(founder, { kind: 'evaluations', fromDateIst: saturday, toDateIst: saturday }),
    );
    expect(exported.rows).toHaveLength(1);
    expect(JSON.stringify(exported)).not.toContain('SECRET-NOTE');

    ok(await api.publishEvaluation(founder, { evaluationId: saved.id, publish: false }));
    expect(ok(await api.listMyPublishedResults(cand.token))).toEqual([]);
  });

  it('does not let an unscored past interview block the next booking', async () => {
    const cand = await person('asha', 'CANDIDATE');
    const slot = (await interviews())[0]!;
    await book(cand.token, slot.id);
    vi.setSystemTime(Date.parse(slot.endUtc) + 60_000);
    founder = await login('founder@example.com');
    cand.token = await login(cand.email);
    const next = getUpcomingSaturdaysIst(3)[2]!;
    ok(await api.generateSaturdaySlots(founder, { dateIst: next }));
    await book(cand.token, (await interviews(next))[0]!.id);
  });

  it('counts bookings, attendance and interviewers in reports', async () => {
    const [c1, c2] = [await person('asha', 'CANDIDATE'), await person('bilal', 'CANDIDATE')];
    const staff = await person('ines', 'INTERVIEWER');
    const slots = await interviews();
    const b1 = await book(c1.token, slots[0]!.id);
    ok(await api.assignInterviewer(founder, { bookingId: b1.id, interviewerId: staff.id }));
    const b2 = await book(c2.token, slots[1]!.id);
    ok(await api.cancelBooking(c2.token, { bookingId: b2.id, reason: 'Unwell' }));
    vi.setSystemTime(Date.parse(slots[0]!.endUtc));
    founder = await login('founder@example.com');
    ok(await api.markAttendance(founder, { bookingId: b1.id, attendance: 'NO_SHOW' }));

    const range = { fromDateIst: saturday, toDateIst: saturday };
    const report = ok(await api.getReport(founder, range));
    expect(report).toMatchObject({
      totalBookings: 2,
      bookingsByStatus: { NO_SHOW: 1, CANCELLED: 1, CONFIRMED: 0 },
      attendance: { NO_SHOW: 1, PENDING: 0 },
      seatsBooked: 1,
      seatsOffered: slots.length * DEFAULT_PLATFORM_SETTINGS.defaultCapacityPerSlot,
      averageScore: null,
      interviewers: [{ name: 'ines Person', assigned: 1, completed: 0, evaluated: 0, averageScore: null }],
    });
    const csv = ok(await api.exportReport(founder, { ...range, kind: 'bookings' }));
    expect(csv.rows.every((r) => r.length === csv.headers.length)).toBe(true);
    expect(csv.rows).toHaveLength(2);
    expect(code(await api.getReport(founder, { fromDateIst: saturday, toDateIst: '2020-01-01' }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(code(await api.getReport(founder, { fromDateIst: '2027-02-31', toDateIst: '2027-03-01' }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(code(await api.getReport(staff.token, range))).not.toBe('OK');
  });

  it('walks a change request through its lifecycle', async () => {
    const staff = await person('ines', 'INTERVIEWER');
    const cand = await person('asha', 'CANDIDATE');
    const cr = ok(
      await api.createChangeRequest(founder, {
        title: '=HYPERLINK("x")',
        description: 'Line 1\nLine 2',
        category: '',
        priority: 'P1',
      }),
    );
    expect(cr).toMatchObject({
      title: '=HYPERLINK("x")',
      status: 'PROPOSED',
      category: 'General',
      requestedByName: expect.any(String),
    });
    expect(ok(await api.listChangeRequests(founder))[0]!.title).toBe('=HYPERLINK("x")');
    const set = (patch: object) => api.updateChangeRequest(founder, { changeRequestId: cr.id, ...patch });
    expect(code(await set({ status: 'DEPLOYED' }))).toBe('CONFLICT');
    for (const status of ['TRIAGED', 'IN_PROGRESS', 'IN_REVIEW', 'APPROVED', 'DEPLOYED']) ok(await set({ status }));
    expect(code(await set({ status: 'PROPOSED' }))).toBe('CONFLICT');
    expect(code(await set({ assignedTo: cand.id }))).toBe('VALIDATION_ERROR');
    expect(ok(await set({ assignedTo: staff.id, qaNotes: 'Checked' }))).toMatchObject({
      assignedToName: 'ines Person',
      qaNotes: 'Checked',
    });
    expect(ok(await set({ assignedTo: null })).assignedTo).toBeNull();
  });

  it('schedules demos and shows interviewers only their own', async () => {
    const [p, a, x] = [
      await person('ines', 'INTERVIEWER'),
      await person('omar', 'INTERVIEWER'),
      await person('zoe', 'INTERVIEWER'),
    ];
    const demo = {
      title: 'Release walkthrough',
      presenterId: p.id,
      startUtc: '2027-01-20T10:00:00.000Z',
      endUtc: '2027-01-20T11:00:00.000Z',
      meetingLink: 'https://meet.example.com/a',
      attendeeIds: [a.id, a.id, p.id],
    };
    expect(code(await api.createDemo(p.token, demo))).toBe('FORBIDDEN');
    expect(code(await api.createDemo(founder, { ...demo, meetingLink: 'javascript:alert(1)' }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(code(await api.createDemo(founder, { ...demo, endUtc: demo.startUtc }))).toBe('VALIDATION_ERROR');
    const made = ok(await api.createDemo(founder, demo));
    expect(made).toMatchObject({ presenterName: 'ines Person', attendeeIds: [a.id], status: 'SCHEDULED' });
    expect(ok(await api.listDemos(a.token))).toHaveLength(1);
    expect(ok(await api.listDemos(x.token))).toHaveLength(0);
    ok(await api.updateDemo(founder, { demoId: made.id, status: 'COMPLETED', summaryNotes: 'Went well' }));
    expect(code(await api.updateDemo(founder, { demoId: made.id, status: 'CANCELLED' }))).toBe('CONFLICT');
  });

  it('queues each notification once and gives candidates no staff access', async () => {
    const cand = await person('asha', 'CANDIDATE');
    await book(cand.token, (await interviews())[0]!.id);
    const queue = ok(await api.listNotifications(founder)).filter((n) => n.recipientEmail === cand.email);
    expect(queue.map((n) => n.template).sort()).toEqual(['booking.confirmed', 'calendar.upsert', 'user.invited']);
    expect(code(await api.retryNotification(founder, queue[0]!.id))).toBe('CONFLICT');

    const t = cand.token;
    const range = { fromDateIst: saturday, toDateIst: saturday };
    const denied = await Promise.all([
      api.listUsers(t),
      api.listAllBookings(t),
      api.listAllWaitlists(t),
      api.listAllSwitchRequests(t),
      api.listAssignedBookings(t),
      api.listEvaluations(t),
      api.listChangeRequests(t),
      api.listDemos(t),
      api.listNotifications(t),
      api.processNotifications(t),
      api.getReport(t, range),
      api.exportReport(t, { ...range, kind: 'bookings' }),
      api.listIdentityAudit(t),
      api.publishEvaluation(t, { evaluationId: 'x', publish: true }),
    ]);
    expect(denied.map(code)).toEqual(denied.map(() => 'FORBIDDEN'));
    expect(code(await api.listAllBookings('not-a-token'))).toBe('UNAUTHORIZED');
  });

  it('lets strangers sign up only when open sign-up is on', async () => {
    await expect(login('new.person@example.com')).rejects.toThrow();
    ok(await api.updateSettings(founder, { registrationMode: 'OPEN_SELF_SIGNUP' }));
    vi.setSystemTime(Date.now() + 10_000);
    const token = await login('new.person@example.com');
    expect(ok(await api.getSession(token))).toMatchObject({
      role: 'CANDIDATE',
      status: 'ACTIVE',
      email: 'new.person@example.com',
    });
  });
});

/** Mirrors the non-race cases of api/src/routes/slot-swaps.test.ts against the local adapter. */
describe('API contract: local backend peer slot swaps', () => {
  let api: LocalDevAdapter;
  let founder: string;
  let saturday: string;
  let slot1: string;
  let slot2: string;
  let slot3: string;
  let ram: Person;
  let tony: Person;
  let priya: Person;

  type Person = { id: string; email: string; token: string };
  type Stored = { bookingDeadlineUtc: string; status: string; slotType: string; bookedCount: number; capacity: number };
  const slotStore = () => (api as unknown as { slots: Map<string, Stored> }).slots;

  async function login(email: string): Promise<string> {
    const otp = ok(await api.requestOtp({ email }));
    return ok(await api.verifyOtp({ email, code: otp.devPreviewCode!, timezone: 'Asia/Kolkata' })).token;
  }

  async function person(email: string, fullName: string, role: Role = 'CANDIDATE'): Promise<Person> {
    const user = ok(await api.inviteUser(founder, { email, fullName, role }));
    const token = await login(email);
    // The local part is the username: ram@… is @ram, tony.stark@… is @tony_stark.
    if (role === 'CANDIDATE') ok(await api.setUsername(token, email.split('@')[0]!.replace(/\./g, '_').slice(0, 15)));
    return { id: user.id, email, token };
  }

  const book = async (who: Person, slotId: string) =>
    ok(
      await api.createBooking(who.token, {
        slotId,
        topicNote: `note ${slotId}`,
        idempotencyKey: `${who.id}-${slotId}`,
      }),
    ).id;
  const ask = (who: Person, requesterBookingId: string, targetSlotId: string, kind?: 'SWAP' | 'ADMIN') =>
    api.createSwitchRequest(who.token, { requesterBookingId, targetSlotId, reason: 'Please swap with me', kind });
  const swapInto = async (who: Person, bookingId: string, slotId: string) =>
    ok(await ask(who, bookingId, slotId, 'SWAP'));
  const respond = (who: Person, id: string, decision: 'ACCEPT' | 'DECLINE') =>
    api.respondToSwapRequest(who.token, { switchRequestId: id, decision });
  const mine = async (who: Person) => ok(await api.listMySwitchRequests(who.token));
  const statusOf = async (who: Person, id: string) => (await mine(who)).find((r) => r.id === id)?.status;
  const incoming = async (who: Person) => ok(await api.listIncomingSwapRequests(who.token));
  const confirmed = async (who: Person) =>
    ok(await api.listMyBookings(who.token)).find((b) => b.status === 'CONFIRMED');
  const review = (id: string, targetSlotId?: string) =>
    api.reviewSwitchRequest(founder, { switchRequestId: id, decision: 'APPROVE', targetSlotId });
  const queued = async (template: string, who: Person) =>
    ok(await api.listNotifications(founder)).filter((n) => n.template === template && n.recipientEmail === who.email)
      .length;
  const error = (res: ApiResult<unknown>) => (res.ok ? 'OK' : `${res.error.code}: ${res.error.message}`);
  const passCutoff = (slotId: string) => {
    slotStore().get(slotId)!.bookingDeadlineUtc = new Date(Date.now() - 60_000).toISOString();
  };
  const ANSWERED = 'CONFLICT: This request was already answered or withdrawn.';

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    api = new LocalDevAdapter();
    founder = await login('founder@example.com');
    saturday = getUpcomingSaturdaysIst(4)[3]!;
    ok(await api.generateSaturdaySlots(founder, { dateIst: saturday }));
    [slot1, slot2, slot3] = ok(await api.listSlots(founder, saturday))
      .filter((s) => s.slotType === 'INTERVIEW')
      .map((s) => s.id) as [string, string, string];
    ram = await person('ram@people.example.com', 'Ram Kumar');
    tony = await person('tony@people.example.com', 'Tony Stark');
    priya = await person('priya@people.example.com', 'Priya Sharma');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ram requests swap with tony', async () => {
    const ramBooking = await book(ram, slot1);
    const tonyBooking = await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    expect(swap).toMatchObject({
      kind: 'SWAP',
      status: 'PENDING',
      counterpartyBookingId: tonyBooking,
      counterpartyName: '@tony',
    });
    expect(swap.expiresAt).toBeTruthy();
    expect(await queued('swap.requested', tony)).toBe(1);
    expect((await mine(ram))[0]!.kind).toBe('SWAP');
    expect(error(await ask(ram, ramBooking, slot3))).toBe(
      'CONFLICT: You already have a pending switch request for this booking.',
    );
  });

  it('refuses a swap into an open slot, the own slot, or past the cut-off', async () => {
    const ramBooking = await book(ram, slot1);
    expect(error(await ask(ram, ramBooking, slot2, 'SWAP'))).toBe(
      'VALIDATION_ERROR: That slot has no one to swap with.',
    );
    expect(code(await ask(ram, ramBooking, slot1, 'SWAP'))).toBe('VALIDATION_ERROR');
    expect(error(await ask(ram, ramBooking, slot2, 'NOPE' as 'SWAP'))).toBe(
      'VALIDATION_ERROR: Choose a swap or an admin request.',
    );
    await book(tony, slot2);
    passCutoff(slot2);
    expect(error(await ask(ram, ramBooking, slot2, 'SWAP'))).toBe('CUTOFF_PASSED: The swap window has closed.');
  });

  it('refuses a swap that involves a legacy multi-seat slot, either side', async () => {
    const LEGACY = "VALIDATION_ERROR: This slot can't be swapped; ask an administrator.";
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    slotStore().get(slot2)!.capacity = 2;
    expect(error(await ask(ram, ramBooking, slot2, 'SWAP'))).toBe(LEGACY);
    slotStore().get(slot2)!.capacity = 1;
    slotStore().get(slot1)!.capacity = 2;
    expect(error(await ask(ram, ramBooking, slot2, 'SWAP'))).toBe(LEGACY);
    // An admin request is still possible.
    expect(ok(await ask(ram, ramBooking, slot2, 'ADMIN')).kind).toBe('ADMIN');
  });

  it('refuses to accept once a slot became a legacy multi-seat slot, and nothing moves', async () => {
    const ramBooking = await book(ram, slot1);
    const tonyBooking = await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    slotStore().get(slot1)!.capacity = 2;
    expect(error(await respond(tony, swap.id, 'ACCEPT'))).toBe(
      "VALIDATION_ERROR: This slot can't be swapped; ask an administrator.",
    );
    expect((await confirmed(ram))!.id).toBe(ramBooking);
    expect((await confirmed(tony))!.id).toBe(tonyBooking);
    expect(await statusOf(ram, swap.id)).toBe('PENDING');
  });

  it('refuses to create or accept a swap when either slot is BLOCKED', async () => {
    const BLOCKED = "VALIDATION_ERROR: That slot can't be swapped right now.";
    const ramBooking = await book(ram, slot1);
    const tonyBooking = await book(tony, slot2);
    slotStore().get(slot2)!.status = 'BLOCKED';
    expect(error(await ask(ram, ramBooking, slot2, 'SWAP'))).toBe(BLOCKED);
    slotStore().get(slot2)!.status = 'FULL';
    const swap = await swapInto(ram, ramBooking, slot2);
    slotStore().get(slot1)!.status = 'BLOCKED';
    expect(error(await respond(tony, swap.id, 'ACCEPT'))).toBe(BLOCKED);
    expect((await confirmed(tony))!.id).toBe(tonyBooking);
    // Declining is still allowed.
    expect(ok(await respond(tony, swap.id, 'DECLINE')).status).toBe('REJECTED');
  });

  it('every view of a swap carries both interview times', async () => {
    const [s1, s2] = ok(await api.listSlots(founder, saturday)).filter((s) => s.slotType === 'INTERVIEW');
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    const times = {
      currentSlotStartUtc: s1!.startUtc,
      currentSlotEndUtc: s1!.endUtc,
      targetSlotStartUtc: s2!.startUtc,
      targetSlotEndUtc: s2!.endUtc,
    };
    expect(swap).toMatchObject(times);
    expect((await incoming(tony))[0]).toMatchObject(times);
    expect((await mine(ram))[0]).toMatchObject(times);
    expect(ok(await api.listAllSwitchRequests(founder))[0]).toMatchObject(times);
  });

  it('tony sees the incoming request without ram identity', async () => {
    const ramBooking = await book(ram, slot1);
    const tonyBooking = await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    const list = await incoming(tony);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: swap.id,
      counterpartyBookingId: tonyBooking,
      requesterShortName: '@ram',
      requesterId: '',
      requesterBookingId: '',
    });
    const seen = JSON.stringify(list);
    for (const secret of ['Ram Kumar', ram.email, ram.id, ramBooking]) expect(seen).not.toContain(secret);
    expect(await incoming(ram)).toHaveLength(0);
    const admin = ok(await api.listAllSwitchRequests(founder))[0]!;
    expect(admin).toMatchObject({
      kind: 'SWAP',
      requesterId: ram.id,
      requesterName: 'Ram Kumar',
      requesterShortName: '@ram',
      counterpartyName: 'Tony Stark',
      requesterUsername: 'ram',
      counterpartyUsername: 'tony',
    });
  });

  it('only the asked candidate can answer, with a valid decision', async () => {
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    expect(error(await respond(ram, swap.id, 'ACCEPT'))).toBe(
      'FORBIDDEN: Only the candidate this swap was asked of can answer it.',
    );
    expect(error(await respond(tony, swap.id, 'MAYBE' as 'ACCEPT'))).toBe(
      'VALIDATION_ERROR: Choose accept or decline.',
    );
    expect(error(await respond(tony, 'swr_missing', 'ACCEPT'))).toBe('NOT_FOUND: Swap request not found.');
  });

  it('accept swaps the slots', async () => {
    const ramBooking = await book(ram, slot1);
    const tonyBooking = await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    const done = ok(await respond(tony, swap.id, 'ACCEPT'));
    expect(done).toMatchObject({ status: 'APPROVED', requesterId: '', requesterBookingId: '' });
    expect(await confirmed(ram)).toMatchObject({
      slotId: slot2,
      rescheduledFromId: ramBooking,
      topicNote: `note ${slot1}`,
    });
    expect(await confirmed(tony)).toMatchObject({ slotId: slot1, rescheduledFromId: tonyBooking });
    const all = ok(await api.listAllBookings(founder));
    for (const id of [ramBooking, tonyBooking]) {
      expect(all.find((b) => b.id === id)).toMatchObject({ status: 'RESCHEDULED', cancelReason: 'Slot swap' });
    }
    for (const id of [slot1, slot2]) expect(slotStore().get(id)).toMatchObject({ bookedCount: 1, status: 'FULL' });
    expect(await queued('booking.rescheduled', ram)).toBe(1);
    expect(await queued('booking.rescheduled', tony)).toBe(1);
    const audit = (api as unknown as { auditEvents: { action: string; entityId: string }[] }).auditEvents;
    expect(audit.filter((e) => e.action === 'switchRequests.swap' && e.entityId === swap.id)).toHaveLength(1);
    expect(error(await respond(tony, swap.id, 'ACCEPT'))).toBe(ANSWERED);
  });

  it('decline marks rejected, emails ram, and a second answer or withdrawal conflicts', async () => {
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    expect(ok(await respond(tony, swap.id, 'DECLINE')).status).toBe('REJECTED');
    expect(await statusOf(ram, swap.id)).toBe('REJECTED');
    expect(await queued('swap.declined', ram)).toBe(1);
    expect((await confirmed(ram))!.slotId).toBe(slot1);
    expect(await incoming(tony)).toHaveLength(0);
    expect(error(await respond(tony, swap.id, 'ACCEPT'))).toBe(ANSWERED);
    expect(error(await api.cancelSwitchRequest(ram.token, swap.id))).toBe(
      'CONFLICT: This switch request is already resolved.',
    );
  });

  it('accept after the request was withdrawn conflicts and changes nothing', async () => {
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    ok(await api.cancelSwitchRequest(ram.token, swap.id));
    expect(error(await respond(tony, swap.id, 'ACCEPT'))).toBe(ANSWERED);
    expect((await confirmed(ram))!.slotId).toBe(slot1);
    expect((await confirmed(tony))!.slotId).toBe(slot2);
  });

  it('respond after cutoff fails, and the swap stays expired if the deadline moves later', async () => {
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    const deadline = slotStore().get(slot2)!.bookingDeadlineUtc;
    passCutoff(slot2);
    expect(error(await respond(tony, swap.id, 'ACCEPT'))).toBe('CUTOFF_PASSED: The swap window has closed.');
    expect(await statusOf(ram, swap.id)).toBe('EXPIRED');
    expect(await incoming(tony)).toHaveLength(0);
    slotStore().get(slot2)!.bookingDeadlineUtc = deadline;
    expect(await statusOf(ram, swap.id)).toBe('EXPIRED');
    expect(error(await api.cancelSwitchRequest(ram.token, swap.id))).toBe(
      'CONFLICT: This switch request is already resolved.',
    );
    ok(await ask(ram, ramBooking, slot3));
  });

  it('cancelling the counterparty booking expires incoming swaps', async () => {
    const ramBooking = await book(ram, slot1);
    const tonyBooking = await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    ok(await api.cancelBooking(founder, { bookingId: tonyBooking, reason: 'Cannot make it' }));
    expect(await statusOf(ram, swap.id)).toBe('EXPIRED');
    expect(await incoming(tony)).toHaveLength(0);
    expect(error(await respond(tony, swap.id, 'ACCEPT'))).toBe(
      'CONFLICT: One of the bookings changed. Refresh and try again.',
    );
  });

  it('accepting one swap expires the others', async () => {
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    const priyaBooking = await book(priya, slot3);
    const ramSwap = await swapInto(ram, ramBooking, slot2);
    const priyaSwap = await swapInto(priya, priyaBooking, slot2);
    expect(await incoming(tony)).toHaveLength(2);
    ok(await respond(tony, ramSwap.id, 'ACCEPT'));
    expect(await statusOf(priya, priyaSwap.id)).toBe('EXPIRED');
    expect(await incoming(tony)).toHaveLength(0);
    expect(code(await respond(tony, priyaSwap.id, 'ACCEPT'))).toBe('CONFLICT');
  });

  it("accepting closes the counterparty's own open request", async () => {
    const ramBooking = await book(ram, slot1);
    const tonyBooking = await book(tony, slot2);
    const own = ok(await ask(tony, tonyBooking, slot3));
    expect(own).toMatchObject({ kind: 'ADMIN', counterpartyBookingId: null, counterpartyName: null, expiresAt: null });
    const swap = await swapInto(ram, ramBooking, slot2);
    ok(await respond(tony, swap.id, 'ACCEPT'));
    expect(await statusOf(tony, own.id)).toBe('CANCELLED');
  });

  it('rescheduling or completing the counterparty booking expires incoming swaps', async () => {
    const ramBooking = await book(ram, slot1);
    const tonyBooking = await book(tony, slot2);
    const first = await swapInto(ram, ramBooking, slot2);
    ok(
      await api.rescheduleBooking(tony.token, {
        bookingId: tonyBooking,
        newSlotId: slot3,
        reason: 'Clash',
        idempotencyKey: 'r1',
      }),
    );
    expect(await statusOf(ram, first.id)).toBe('EXPIRED');

    const second = await swapInto(ram, ramBooking, slot3);
    const moved = (await confirmed(tony))!;
    vi.setSystemTime(Date.parse(moved.slotStartUtc) + 60_000);
    founder = await login('founder@example.com');
    ram.token = await login(ram.email);
    ok(await api.markAttendance(founder, { bookingId: moved.id, attendance: 'PRESENT' }));
    expect(await statusOf(ram, second.id)).toBe('EXPIRED');
  });

  it('saving a scorecard closes the open request of that booking', async () => {
    const ramBooking = await book(ram, slot1);
    const own = ok(await ask(ram, ramBooking, slot3));
    vi.setSystemTime(Date.parse(ok(await api.listMyBookings(ram.token))[0]!.slotStartUtc) + 60_000);
    founder = await login('founder@example.com');
    ram.token = await login(ram.email);
    const rubric = ok(await api.getSettings(founder)).defaultRubric;
    ok(
      await api.saveEvaluation(founder, {
        bookingId: ramBooking,
        scores: rubric.map((c) => ({ criterionId: c.id, score: 3 })),
        outcome: 'YES',
        privateNotes: '',
        candidateFeedback: 'Good work today.',
      }),
    );
    expect(await statusOf(ram, own.id)).toBe('CANCELLED');
  });

  it('admin cannot review a swap', async () => {
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    expect(error(await review(swap.id, slot3))).toBe('CONFLICT: Candidates settle swaps themselves.');
    expect(await statusOf(ram, swap.id)).toBe('PENDING');
  });

  it('admin approves a request into a different free slot', async () => {
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    const req = ok(await ask(ram, ramBooking, slot2));
    const done = ok(await review(req.id, slot3));
    expect(done).toMatchObject({ status: 'APPROVED', targetSlotId: slot3 });
    expect((await confirmed(ram))!.slotId).toBe(slot3);
    expect(error(await review(req.id))).toBe('CONFLICT: This switch request is already resolved.');
  });

  it('admin cannot approve into a full, own, blocked or break slot', async () => {
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    const req = ok(await ask(ram, ramBooking, slot2));
    expect(error(await review(req.id))).toBe('SLOT_FULL: Target slot is unavailable.');
    expect(error(await review(req.id, slot1))).toBe(
      'VALIDATION_ERROR: Choose a slot other than the candidate’s current one.',
    );
    expect(error(await review(req.id, 'slt_missing'))).toBe('NOT_FOUND: Slot not found.');
    slotStore().get(slot3)!.status = 'BLOCKED';
    expect(code(await review(req.id, slot3))).toBe('SLOT_FULL');
    Object.assign(slotStore().get(slot3)!, { status: 'OPEN', slotType: 'BREAK' });
    expect(code(await review(req.id, slot3))).toBe('SLOT_FULL');
    expect((await confirmed(ram))!.slotId).toBe(slot1);
    expect(await statusOf(ram, req.id)).toBe('PENDING');
  });

  it('admin review of a withdrawn request conflicts and sends nothing', async () => {
    const ramBooking = await book(ram, slot1);
    const req = ok(await ask(ram, ramBooking, slot2));
    ok(await api.cancelSwitchRequest(ram.token, req.id));
    expect(code(await review(req.id))).toBe('CONFLICT');
    expect(await queued('booking.rescheduled', ram)).toBe(0);
  });

  it('a merge that cancels the counterparty booking expires the swap', async () => {
    const ramBooking = await book(ram, slot1);
    const tonyBooking = await book(tony, slot2);
    const swap = await swapInto(ram, ramBooking, slot2);
    const kept = await person('tony.stark@people.example.com', 'Tony Stark');
    await book(kept, slot3);
    const preview = ok(await api.previewAccountMerge(founder, kept.id, tony.id));
    ok(
      await api.mergeAccounts(founder, {
        keepId: kept.id,
        removeId: tony.id,
        confirmEmail: tony.email,
        keepVersion: preview.keep.version,
        removeVersion: preview.remove.version,
      }),
    );
    const cancelled = ok(await api.listAllBookings(founder)).find((b) => b.id === tonyBooking);
    expect(cancelled!.status).toBe('CANCELLED');
    expect(await statusOf(ram, swap.id)).toBe('EXPIRED');
  });

  it('keeps up to 300 characters of the switch reason and the review note, like the Worker', async () => {
    const ramBooking = await book(ram, slot1);
    const long = 'x'.repeat(400);
    const req = ok(
      await api.createSwitchRequest(ram.token, { requesterBookingId: ramBooking, targetSlotId: slot2, reason: long }),
    );
    expect(req.reason).toHaveLength(300);
    const done = ok(
      await api.reviewSwitchRequest(founder, { switchRequestId: req.id, decision: 'REJECT', reviewNote: long }),
    );
    expect(done.reviewNote).toHaveLength(300);
  });

  it('labels a preferred waitlist slot with a middle dot', async () => {
    const entry = ok(await api.joinWaitlist(ram.token, { targetDateIst: saturday, preferredSlotId: slot1 }));
    expect(entry.preferredSlotLabel).toMatch(new RegExp(`^${saturday} \u00b7 `));
  });

  it('admin moving the counterparty expires incoming swaps', async () => {
    const ramBooking = await book(ram, slot1);
    const tonyBooking = await book(tony, slot2);
    const own = ok(await ask(tony, tonyBooking, slot3));
    const swap = await swapInto(ram, ramBooking, slot2);
    ok(await review(own.id));
    expect(await statusOf(ram, swap.id)).toBe('EXPIRED');
    expect(await incoming(tony)).toHaveLength(0);
  });
});

/** Mirrors api/src/routes/usernames.test.ts on the in-browser demo adapter (docs/USERNAMES.md). */
describe('API contract: local backend usernames', () => {
  type Person = { id: string; email: string; token: string };
  let api: ApiAdapter;
  let founder: string;
  let saturday: string;
  let slot1: string;
  let slot2: string;
  let ram: Person;
  let tony: Person;

  async function login(email: string): Promise<string> {
    const otp = ok(await api.requestOtp({ email }));
    return ok(await api.verifyOtp({ email, code: otp.devPreviewCode!, timezone: 'Asia/Kolkata' })).token;
  }
  async function candidate(email: string, fullName: string): Promise<Person> {
    const user = ok(await api.inviteUser(founder, { email, fullName, role: 'CANDIDATE' }));
    return { id: user.id, email, token: await login(email) };
  }
  const error = (res: ApiResult<unknown>) => (res.ok ? 'OK' : `${res.error.code}: ${res.error.message}`);
  const me = async (who: Person) => ok(await api.getSession(who.token));
  const book = async (who: Person, slotId: string) =>
    ok(await api.createBooking(who.token, { slotId, topicNote: '', idempotencyKey: `k-${slotId}-${who.id}` })).id;
  const users = () => (api as unknown as { users: Map<string, { username?: string | null }> }).users;
  const holderOf = async (who: Person, slotId: string) =>
    ok(await api.listSlots(who.token, saturday)).find((s) => s.id === slotId)!;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    api = new LocalDevAdapter();
    founder = await login('founder@example.com');
    saturday = getUpcomingSaturdaysIst(4)[3]!;
    ok(await api.generateSaturdaySlots(founder, { dateIst: saturday }));
    [slot1, slot2] = ok(await api.listSlots(founder, saturday))
      .filter((s) => s.slotType === 'INTERVIEW')
      .map((s) => s.id) as [string, string];
    ram = await candidate('ram@people.example.com', 'Ram Kumar');
    tony = await candidate('tony@people.example.com', 'Tony Stark');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sets a username; the session carries it', async () => {
    expect(await me(ram)).toMatchObject({ username: null, usernameChangeableAt: null });
    expect(ok(await api.setUsername(ram.token, '  Ram_K '))).toMatchObject({
      username: 'Ram_K',
      usernameChangeableAt: null,
    });
    expect(await me(ram)).toMatchObject({ username: 'Ram_K', usernameChangeableAt: null });
  });

  it('refuses bad formats and reserved names with the Worker messages', async () => {
    expect(error(await api.setUsername(ram.token, 'ab'))).toBe('VALIDATION_ERROR: Usernames are 3–15 characters.');
    expect(error(await api.setUsername(ram.token, '1tony'))).toBe(
      'VALIDATION_ERROR: Usernames must start with a letter.',
    );
    expect(error(await api.setUsername(ram.token, 'tony-dev'))).toBe(
      'VALIDATION_ERROR: Usernames can use only letters, digits and _.',
    );
    expect(error(await api.setUsername(ram.token, 'support_team'))).toBe(
      'VALIDATION_ERROR: That username is reserved. Choose another.',
    );
  });

  it('a reserved name already held can be saved again or recased, not newly taken', async () => {
    users().get(ram.id)!.username = 'mentor';
    ok(await api.setUsername(ram.token, 'mentor'));
    expect(ok(await api.setUsername(ram.token, 'Mentor')).username).toBe('Mentor');
    expect(error(await api.setUsername(ram.token, 'support'))).toBe(
      'VALIDATION_ERROR: That username is reserved. Choose another.',
    );
  });

  it('the admin users search matches usernames, with or without the @', async () => {
    ok(await api.setUsername(tony.token, 'Iron_Coder'));
    for (const search of ['iron_co', '@Iron_Coder']) {
      expect(ok(await api.searchUsers(founder, { search })).items.map((u) => u.id)).toEqual([tony.id]);
      expect(ok(await api.listUsers(founder, { search })).map((u) => u.id)).toEqual([tony.id]);
    }
  });

  it('case-insensitive duplicate → CONFLICT', async () => {
    ok(await api.setUsername(tony.token, 'Tony_Dev'));
    expect(error(await api.setUsername(ram.token, 'tony_dev'))).toBe('CONFLICT: That username is taken.');
    expect((await me(ram)).username).toBeNull();
  });

  it('the first set is free; a change starts 30 days; changing only the casing is always allowed', async () => {
    ok(await api.setUsername(ram.token, 'ram_first'));
    ok(await api.setUsername(ram.token, 'ram_second'));
    const changeableAt = new Date(START.getTime() + 30 * DAY).toISOString();
    expect((await me(ram)).usernameChangeableAt).toBe(changeableAt);
    expect(error(await api.setUsername(ram.token, 'ram_third'))).toBe(
      `CONFLICT: ${usernameTooSoonMessage(changeableAt)}`,
    );
    expect(ok(await api.setUsername(ram.token, 'RAM_SECOND')).usernameChangeableAt).toBe(changeableAt);

    vi.setSystemTime(new Date(START.getTime() + 30 * DAY + 1000));
    ram.token = await login(ram.email);
    expect((await me(ram)).usernameChangeableAt).toBeNull();
    expect(ok(await api.setUsername(ram.token, 'ram_third')).username).toBe('ram_third');
  });

  it('slot holderName === @tony_dev; holder without username shows Booked', async () => {
    ok(await api.setUsername(tony.token, 'tony_dev'));
    ok(await api.setUsername(ram.token, 'ram_k'));
    await book(tony, slot1);
    expect(await holderOf(ram, slot1)).toMatchObject({ holderName: '@tony_dev', heldByMe: false });
    expect(await holderOf(tony, slot1)).toMatchObject({ holderName: '@tony_dev', heldByMe: true });
    users().get(tony.id)!.username = null; // an account from before usernames
    expect((await holderOf(ram, slot1)).holderName).toBe('Booked');
  });

  it('swap DTO names are handles; the admin list keeps real names and adds usernames', async () => {
    ok(await api.setUsername(ram.token, 'ram_k'));
    ok(await api.setUsername(tony.token, 'tony_dev'));
    const ramBooking = await book(ram, slot1);
    await book(tony, slot2);
    const swap = ok(
      await api.createSwitchRequest(ram.token, {
        requesterBookingId: ramBooking,
        targetSlotId: slot2,
        reason: 'Please swap with me',
        kind: 'SWAP',
      }),
    );
    expect(swap).toMatchObject({ counterpartyName: '@tony_dev', requesterShortName: '@ram_k' });
    const incoming = ok(await api.listIncomingSwapRequests(tony.token));
    expect(incoming[0]).toMatchObject({ requesterShortName: '@ram_k' });
    expect(JSON.stringify(incoming)).not.toContain('Ram Kumar');
    expect(ok(await api.listAllSwitchRequests(founder))[0]).toMatchObject({
      requesterName: 'Ram Kumar',
      requesterUsername: 'ram_k',
      counterpartyName: 'Tony Stark',
      counterpartyUsername: 'tony_dev',
      requesterShortName: '@ram_k',
    });
  });

  it('booking, reschedule, waitlist join and switch request without username → USERNAME_REQUIRED', async () => {
    const REQUIRED = 'USERNAME_REQUIRED: Choose a username before booking.';
    expect(error(await api.createBooking(ram.token, { slotId: slot1, topicNote: '', idempotencyKey: 'x' }))).toBe(
      REQUIRED,
    );
    ok(await api.setUsername(ram.token, 'ram_k'));
    const bookingId = await book(ram, slot1);
    users().get(ram.id)!.username = null;
    expect(
      error(
        await api.rescheduleBooking(ram.token, { bookingId, newSlotId: slot2, reason: 'Clash', idempotencyKey: 'r' }),
      ),
    ).toBe(REQUIRED);
    expect(error(await api.joinWaitlist(ram.token, { targetDateIst: saturday }))).toBe(REQUIRED);
    for (const kind of ['SWAP', 'ADMIN'] as const) {
      expect(
        error(
          await api.createSwitchRequest(ram.token, {
            requesterBookingId: bookingId,
            targetSlotId: slot2,
            reason: 'Please swap with me',
            kind,
          }),
        ),
      ).toBe(REQUIRED);
    }
    // Staff are never stopped.
    expect(
      ok(
        await api.rescheduleBooking(founder, {
          bookingId,
          newSlotId: slot2,
          reason: 'Admin move',
          idempotencyKey: 'a',
        }),
      ).slotId,
    ).toBe(slot2);
  });

  async function merge(keep: Person, remove: Person) {
    const preview = ok(await api.previewAccountMerge(founder, keep.id, remove.id));
    ok(
      await api.mergeAccounts(founder, {
        keepId: keep.id,
        removeId: remove.id,
        confirmEmail: remove.email,
        keepVersion: preview.keep.version,
        removeVersion: preview.remove.version,
      }),
    );
  }

  it("merge keeps primary's username and frees the duplicate's", async () => {
    ok(await api.setUsername(ram.token, 'ram_keep'));
    ok(await api.setUsername(tony.token, 'tony_gone'));
    await merge(ram, tony);
    expect(users().get(ram.id)!.username).toBe('ram_keep');
    expect(users().get(tony.id)!.username).toBeNull();
    const priya = await candidate('priya@people.example.com', 'Priya Sharma');
    expect(ok(await api.setUsername(priya.token, 'tony_gone')).username).toBe('tony_gone');
  });

  it("merge adopts secondary's username when the primary has none", async () => {
    ok(await api.setUsername(tony.token, 'tony_first'));
    ok(await api.setUsername(tony.token, 'Tony_Dev'));
    await merge(ram, tony);
    const kept = users().get(ram.id)!;
    expect(kept.username).toBe('Tony_Dev');
    expect((kept as { usernameChangeableAt?: string | null }).usernameChangeableAt).toBe(
      new Date(START.getTime() + 30 * DAY).toISOString(),
    );
    expect(users().get(tony.id)!.username).toBeNull();
  });

  it('seeded demo candidates have usernames, except one left for the choose-a-username screen', async () => {
    const all = ok(await api.listUsers(founder)).filter(
      (u) => u.role === 'CANDIDATE' && u.email.endsWith('@example.com'),
    );
    const byEmail = Object.fromEntries(all.map((u) => [u.email, u.username ?? null]));
    expect(byEmail).toMatchObject({
      'candidate@example.com': 'ananya_v',
      'dev.patel@example.com': 'dev_patel',
      'kavya.rao@example.com': null,
    });
  });

  it('founder clears a username: same checks, name freed, slot shows "Booked", 30-day clock kept', async () => {
    ok(await api.setUsername(tony.token, 'tony_one'));
    ok(await api.setUsername(tony.token, 'rude_name'));
    const changeableAt = (await me(tony)).usernameChangeableAt;
    expect(changeableAt).not.toBeNull();
    await book(tony, slot1);

    ok(await api.inviteUser(founder, { email: 'co@people.example.com', fullName: 'Co Founder', role: 'CO_FOUNDER' }));
    const co = await login('co@people.example.com');
    expect(error(await api.clearUsername(co, tony.id))).toMatch(/^FORBIDDEN/);
    expect(error(await api.clearUsername(ram.token, tony.id))).toMatch(/^FORBIDDEN/);
    expect(error(await api.clearUsername(founder, ram.id))).toBe('CONFLICT: This account has no username to clear.');
    expect(error(await api.clearUsername(founder, 'usr_nobody'))).toMatch(/^NOT_FOUND/);

    expect(ok(await api.clearUsername(founder, tony.id))).toMatchObject({ id: tony.id, username: null });
    expect(await me(tony)).toMatchObject({ username: null, usernameChangeableAt: changeableAt });
    expect((await holderOf(ram, slot1)).holderName).toBe('Booked');
    const audit = ok(await api.listIdentityAudit(founder)).find((a) => a.action === 'users.clearUsername');
    expect(audit?.summary).toBe('Cleared the username @rude_name of tony@people.example.com');

    ok(await api.setUsername(ram.token, 'rude_name'));
    ok(await api.setUsername(tony.token, 'tony_two'));
    expect(error(await api.setUsername(tony.token, 'tony_three'))).toMatch(/^CONFLICT: /);
  });
});
