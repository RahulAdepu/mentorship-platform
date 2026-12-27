// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getUpcomingSaturdaysIst } from '@/lib/scheduling';
import { istMinuteOfDay } from '../../shared/slot-edit';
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
    return { id: user.id, email, token: await login(email) };
  }

  const interviews = async (date = saturday) =>
    ok(await api.listSlots(founder, date)).filter((s) => s.slotType === 'INTERVIEW');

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
    ok(await api.updateSlot(founder, { slotId: slot!.id, capacity: 2 })); // one seat by default; two candidates share it here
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
    ok(await api.updateSlot(founder, { slotId: slot!.id, capacity: 3 }));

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
