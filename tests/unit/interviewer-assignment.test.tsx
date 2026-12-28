import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';
import { getNavItemsForRole } from '@/app/navigation';
import { interviewerOptions } from '@/features/admin/interviewerOptions';
import { getUpcomingSaturdaysIst } from '@/lib/scheduling';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';
import type { BookingDTO, UserDTO } from '@/types/domain';
import { IST_ZONE, formatTimeRange } from '../../shared/datetime';
import { canInterview, interviewerBusyMessage } from '../../shared/interviewers';

// Docs: docs/INTERVIEWER_ASSIGNMENT.md

const user = (id: string, fullName: string, role: UserDTO['role'], status: UserDTO['status'] = 'ACTIVE'): UserDTO => ({
  id,
  email: `${id}@example.com`,
  fullName,
  role,
  emailVerified: true,
  status,
  timezone: IST_ZONE,
  timezoneSource: 'default',
  lastLoginAt: null,
});

const USERS = [
  user('f', 'Aarav Mehta', 'FOUNDER'),
  user('c', 'Priya Nair', 'CO_FOUNDER'),
  user('i1', 'Rohan Kulkarni', 'INTERVIEWER'),
  user('i2', 'Meera Iyer', 'INTERVIEWER'),
  user('i3', 'Old Interviewer', 'INTERVIEWER', 'SUSPENDED'),
  user('k', 'Ananya Verma', 'CANDIDATE'),
];

const START = '2027-01-02T04:30:00.000Z'; // 10 AM IST
const END = '2027-01-02T05:30:00.000Z';

const booking = (id: string, interviewerId: string | null, extra: Partial<BookingDTO> = {}): BookingDTO =>
  ({
    id,
    slotId: 'slt_1',
    slotStartUtc: START,
    slotEndUtc: END,
    status: 'CONFIRMED',
    interviewerId,
    interviewerName: USERS.find((u) => u.id === interviewerId)?.fullName ?? null,
    candidateName: `Candidate ${id}`,
    ...extra,
  }) as BookingDTO;

describe('who can interview (shared rule)', () => {
  it('is INTERVIEWER only by default; founders only with the setting; never candidates', () => {
    expect(canInterview('INTERVIEWER', false)).toBe(true);
    expect(canInterview('FOUNDER', false)).toBe(false);
    expect(canInterview('CO_FOUNDER', undefined)).toBe(false);
    expect(canInterview('FOUNDER', true)).toBe(true);
    expect(canInterview('CO_FOUNDER', true)).toBe(true);
    expect(canInterview('CANDIDATE', true)).toBe(false);
  });

  it('writes the busy message with the IST range and the candidate', () => {
    expect(interviewerBusyMessage('Rohan', { startUtc: START, endUtc: END, candidateName: 'Ananya' })).toBe(
      'Rohan already has an interview 10–11 AM IST (with Ananya). Choose another interviewer or time.',
    );
  });
});

describe('interviewer picker options', () => {
  it('lists only active interviewers by default', () => {
    const opts = interviewerOptions(booking('b1', null), USERS, [], false, IST_ZONE);
    expect(opts.map((o) => o.label)).toEqual(['Not assigned', 'Rohan Kulkarni', 'Meera Iyer']);
  });

  it('adds founders, marked, when founders can interview', () => {
    const opts = interviewerOptions(booking('b1', null), USERS, [], true, IST_ZONE);
    expect(opts.map((o) => o.label)).toEqual([
      'Not assigned',
      'Aarav Mehta (Founder)',
      'Priya Nair (Co-founder)',
      'Rohan Kulkarni',
      'Meera Iyer',
    ]);
  });

  it('disables a busy interviewer with the reason, also for another seat of the same slot', () => {
    const first = booking('b1', 'i1');
    const second = booking('b2', null);
    const opts = interviewerOptions(second, USERS, [first, second], false, IST_ZONE);
    const rohan = opts.find((o) => o.value === 'i1')!;
    expect(rohan).toMatchObject({
      disabled: true,
      label: 'Rohan Kulkarni · Busy 10–11 AM',
      title: 'Busy 10–11 AM (with Candidate b1)',
    });
    expect(opts.find((o) => o.value === 'i2')!.disabled).toBeUndefined();
    // The interviewer's own booking keeps them selectable.
    expect(
      interviewerOptions(first, USERS, [first, second], false, IST_ZONE).find((o) => o.value === 'i1')!.disabled,
    ).toBeUndefined();
  });

  it('ignores cancelled and non-overlapping interviews', () => {
    const cancelled = booking('b1', 'i1', { status: 'CANCELLED' });
    const later = booking('b3', 'i1', { slotStartUtc: END, slotEndUtc: '2027-01-02T06:30:00.000Z' });
    const opts = interviewerOptions(booking('b2', null), USERS, [cancelled, later], false, IST_ZONE);
    expect(opts.find((o) => o.value === 'i1')!.disabled).toBeUndefined();
  });

  it('keeps an existing founder or inactive assignee visible so they can be reassigned', () => {
    const founderOpts = interviewerOptions(booking('b1', 'f'), USERS, [], false, IST_ZONE);
    expect(founderOpts.at(-1)).toMatchObject({ value: 'f', label: 'Aarav Mehta (Founder) · not an interviewer' });
    const inactiveOpts = interviewerOptions(booking('b1', 'i3'), USERS, [], false, IST_ZONE);
    expect(inactiveOpts.at(-1)).toMatchObject({ value: 'i3', label: 'Old Interviewer (inactive)' });
  });
});

describe('navigation', () => {
  it("shows founders 'My interviews' only when founders can interview", () => {
    const labels = (on?: boolean) => getNavItemsForRole('FOUNDER', { foundersCanInterview: on }).map((i) => i.label);
    expect(labels()).not.toContain('My interviews');
    expect(labels(true)).toContain('My interviews');
    expect(getNavItemsForRole('INTERVIEWER', { foundersCanInterview: true }).map((i) => i.label)).not.toContain(
      'My interviews',
    );
  });
});

describe('local demo adapter', () => {
  async function loginAs(adapter: LocalDevAdapter, email: string) {
    const otp = await adapter.requestOtp({ email });
    if (!otp.ok || !otp.data.devPreviewCode) throw new Error(`OTP failed for ${email}`);
    const sess = await adapter.verifyOtp({ email, code: otp.data.devPreviewCode, timezone: IST_ZONE });
    if (!sess.ok) throw new Error(`Verify failed for ${email}`);
    return sess.data.token;
  }

  it('refuses founders by default and names the clash for a second seat', async () => {
    const adapter = new LocalDevAdapter();
    const founder = await loginAs(adapter, 'founder@example.com');
    const invited = await adapter.inviteUser(founder, {
      email: 'second.c@example.com',
      fullName: 'Second Candidate',
      role: 'CANDIDATE',
    });
    expect(invited.ok).toBe(true);
    const slots = await adapter.listSlots(founder, getUpcomingSaturdaysIst(2)[1]!);
    if (!slots.ok) throw new Error('no slots');
    const slot = slots.data.find((s) => s.slotType === 'INTERVIEW' && s.bookedCount === 0)!;
    // A legacy two-seat slot: the API no longer allows making one.
    (adapter as unknown as { slots: Map<string, { capacity: number }> }).slots.get(slot.id)!.capacity = 2;

    const b1 = await adapter.createManualBooking(founder, { candidateId: 'usr_candidate_01', slotId: slot.id });
    const users = await adapter.listUsers(founder);
    if (!b1.ok || !users.ok) throw new Error('setup failed');
    const second = users.data.find((u) => u.email === 'second.c@example.com')!;
    const b2 = await adapter.createManualBooking(founder, { candidateId: second.id, slotId: slot.id });
    if (!b2.ok) throw new Error(b2.error.message);

    const asFounder = await adapter.assignInterviewer(founder, {
      bookingId: b1.data.id,
      interviewerId: 'usr_founder_01',
    });
    expect(asFounder.ok).toBe(false);
    if (!asFounder.ok) expect(asFounder.error.message).toMatch(/Founders are not interviewers/);

    expect(
      (await adapter.assignInterviewer(founder, { bookingId: b1.data.id, interviewerId: 'usr_interviewer_01' })).ok,
    ).toBe(true);
    const clash = await adapter.assignInterviewer(founder, {
      bookingId: b2.data.id,
      interviewerId: 'usr_interviewer_01',
    });
    expect(clash.ok).toBe(false);
    if (!clash.ok) {
      expect(clash.error.code).toBe('CONFLICT');
      expect(clash.error.message).toBe(
        `Rohan Kulkarni already has an interview ${formatTimeRange(slot.startUtc, slot.endUtc, IST_ZONE)} IST (with Ananya Verma). Choose another interviewer or time.`,
      );
    }

    expect((await adapter.updateSettings(founder, { foundersCanInterview: true })).ok).toBe(true);
    expect(
      (await adapter.assignInterviewer(founder, { bookingId: b2.data.id, interviewerId: 'usr_founder_01' })).ok,
    ).toBe(true);
  });
});

describe('Settings toggle and Bookings picker (app)', () => {
  beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
  afterAll(() => void vi.useRealTimers());
  afterEach(cleanup);

  it("turns 'Founders can interview' on and off", async () => {
    sessionStorage.clear();
    window.location.hash = '#/login';
    render(<App />);
    vi.setSystemTime(Date.now() + 10_000);
    fireEvent.change(await screen.findByLabelText(/email address/i), { target: { value: 'founder@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send verification code/i }));
    const preview = await screen.findByText(/local dev otp preview/i);
    const code = /\b\d{6}\b/.exec(preview.parentElement!.textContent!)![0];
    fireEvent.change(screen.getByLabelText(/6-digit verification code/i), { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: /verify & sign in/i }));
    await screen.findAllByRole('link', { name: /my profile/i });
    expect(screen.queryByRole('link', { name: /my interviews/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('link', { name: /^settings$/i })[0]!);
    const toggle = await screen.findByRole('switch', { name: 'Founders can interview' }, { timeout: 5000 });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(await screen.findByText('Founders can now be assigned as interviewers.')).toBeInTheDocument();
    expect(await screen.findByRole('switch', { name: 'Founders can interview' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect((await screen.findAllByRole('link', { name: /my interviews/i })).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('switch', { name: 'Founders can interview' }));
    expect(await screen.findByText('Founders are no longer offered as interviewers.')).toBeInTheDocument();

    // Bookings: the picker lists interviewers only.
    fireEvent.click(screen.getAllByRole('link', { name: /^bookings$/i })[0]!);
    fireEvent.change(await screen.findByLabelText('Show'), { target: { value: 'ALL' } });
    const picker = (await screen.findAllByLabelText(/^Interviewer for /))[0]!;
    const labels = within(picker)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(labels).toContain('Rohan Kulkarni');
    expect(labels.some((l) => l?.includes('Aarav Mehta'))).toBe(false);
    expect(labels.some((l) => l?.includes('Priya Nair'))).toBe(false);
  });
});
