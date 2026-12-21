// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANGE_REQUEST_TRANSITIONS } from '@/lib/evaluations';
import { getUpcomingSaturdaysIst } from '@/lib/scheduling';
import { createGas, type Gas } from '../helpers/gasHarness';

const FOUNDER = 'founder@example.com';
const CANDIDATE = 'asha@example.com';

describe('Apps Script backend: storage, delivery and limits', () => {
  let gas: Gas;
  let founder: string;

  // The Apps Script harness returns untyped JSON envelopes; tests poke at arbitrary payload fields.
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const call = (action: string, payload: object = {}, token: string | null = founder): any =>
    gas.post({ action, token, requestId: 'r1', payload });
  const ok = (action: string, payload: object = {}, token: string | null = founder): any => {
    const res = call(action, payload, token);
    if (!res.ok) throw new Error(`${action}: ${res.error.code} ${res.error.message}`);
    return res.data;
  };
  /* eslint-enable @typescript-eslint/no-explicit-any */
  const login = (email: string) => {
    ok('auth.requestOtp', { email }, null);
    return ok('auth.verifyOtp', { email, code: gas.lastCode(email), timezone: 'Asia/Kolkata' }, null).token as string;
  };
  const deliver = () => gas.call<{ sent: number; failed: number } | null>('processNotificationQueue()');
  const mailTo = (email: string) => gas.outbox.filter((m) => m.to === email && !/verification code/.test(m.subject));

  function bookedCandidate() {
    const user = ok('users.invite', { email: CANDIDATE, fullName: 'Asha Rao', role: 'CANDIDATE' });
    const saturday = getUpcomingSaturdaysIst(2)[1]!;
    const slots = ok('slots.generateSaturday', { dateIst: saturday }).filter(
      (s: { slotType: string }) => s.slotType === 'INTERVIEW',
    );
    const booking = ok('admin.manualBooking', { candidateId: user.id, slotId: slots[0].id, topicNote: 'Graphs' });
    return { user, slots, booking, saturday };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T06:00:00Z') });
    gas = createGas();
    founder = login(FOUNDER);
  });
  afterEach(() => vi.useRealTimers());

  it('routes every action the frontend adapter sends', () => {
    const source = readFileSync('src/services/adapters/gasAdapter.ts', 'utf8');
    const actions = [...source.matchAll(/'([a-zA-Z]+\.[a-zA-Z]+)'/g)].map((m) => m[1]!);
    expect(actions.length).toBeGreaterThan(40);
    const unrouted = actions.filter((a) => {
      const res = a === 'auth.logout' ? { ok: true } : call(a);
      return !res.ok && (res.error.message === 'Unknown API action.' || res.error.code === 'INTERNAL_ERROR');
    });
    expect(unrouted).toEqual([]);
  });

  it('does not treat built-in object properties as actions', () => {
    for (const action of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(call(action).error.message).toBe('Unknown API action.');
    }
  });

  it('uses the same change-request transitions as the frontend', () => {
    const source = readFileSync('backend/gas/OpsService.gs', 'utf8');
    const block = /var TRANSITIONS = (\{[\s\S]*?\n {2}\});/.exec(source)![1]!;
    expect(new Function(`return ${block}`)()).toEqual(CHANGE_REQUEST_TRANSITIONS);
  });

  it('stores text exactly, so Sheets cannot turn it into dates, numbers or formulas', () => {
    const { saturday } = bookedCandidate();
    expect(gas.table('interview_slots').every((s) => s.dateIst === saturday)).toBe(true);
    for (const title of ['=IMPORTXML("http://x")', '2027-01-09', 'false', '12345', "'quoted"]) {
      const made = ok('changeRequests.create', { title, description: '+1 for this', category: 'x', priority: 'P2' });
      const stored = gas.table('change_requests').find((r) => r.id === made.id)!;
      expect(stored).toMatchObject({ title, description: '+1 for this' });
    }
  });

  it('stores only hashes of sign-in codes and sessions', () => {
    const dump = JSON.stringify([gas.table('auth_challenges'), gas.table('sessions'), gas.table('audit_logs')]);
    expect(dump).not.toContain(founder);
    expect(dump).not.toContain(gas.lastCode(FOUNDER));
  });

  it('sends email and a calendar invite once, and keeps the event in step with changes', () => {
    const { booking, slots } = bookedCandidate();
    const interviewer = ok('users.invite', { email: 'ines@example.com', fullName: 'Ines Lee', role: 'INTERVIEWER' });
    login('ines@example.com');
    expect(deliver()).toEqual({ sent: 4, failed: 0 });
    expect(mailTo(CANDIDATE).map((m) => m.subject)).toEqual([
      'You have been invited to the Mentorship Platform',
      expect.stringMatching(/^Interview confirmed: /),
    ]);
    expect(gas.events).toHaveLength(1);
    expect(gas.events[0]!.guests).toEqual([CANDIDATE]);
    expect(gas.events[0]!.start.toISOString()).toBe(slots[0].startUtc);
    expect(deliver()).toEqual({ sent: 0, failed: 0 });

    ok('bookings.assignInterviewer', { bookingId: booking.id, interviewerId: interviewer.id });
    deliver();
    expect(gas.events).toHaveLength(1);
    expect(gas.events[0]!.guests).toEqual([CANDIDATE, 'ines@example.com']);
    expect(mailTo('ines@example.com').pop()!.body).toContain('Asha Rao');
    expect(ok('bookings.listAll')[0].calendarSyncStatus).toBe('SYNCED');

    ok('bookings.reschedule', { bookingId: booking.id, newSlotId: slots[1].id, reason: 'Clash', idempotencyKey: 'm' });
    deliver();
    expect(gas.events.map((e) => e.deleted)).toEqual([true, false]);
    expect(gas.events[1]!.start.toISOString()).toBe(slots[1].startUtc);
  });

  it('creates and removes demo events', () => {
    const me = ok('auth.getSession');
    const demo = ok('demos.create', {
      title: 'Walkthrough',
      presenterId: me.id,
      attendeeIds: [],
      meetingLink: '',
      startUtc: '2027-01-20T10:00:00Z',
      endUtc: '2027-01-20T11:00:00Z',
    });
    deliver();
    expect(gas.events[0]).toMatchObject({ title: 'Demo: Walkthrough', deleted: false });
    ok('demos.update', { demoId: demo.id, status: 'CANCELLED' });
    deliver();
    expect(gas.events[0]!.deleted).toBe(true);
  });

  it('never sends an invite for a booking cancelled before delivery', () => {
    const { booking } = bookedCandidate();
    ok('bookings.cancel', { bookingId: booking.id, reason: 'Not needed' });
    deliver();
    expect(gas.events).toHaveLength(0);
  });

  it('backs off on failure, gives up after five attempts, and can be retried by an admin', () => {
    bookedCandidate();
    gas.state.calendarError = 'Calendar is down';
    expect(deliver()).toEqual({ sent: 2, failed: 1 });
    const failed = () => ok('notifications.list').find((n: { channel: string }) => n.channel === 'CALENDAR');
    expect(failed()).toMatchObject({ status: 'FAILED', attempts: 1, lastError: 'Calendar is down' });
    expect(deliver()).toEqual({ sent: 0, failed: 0 }); // waits for its retry time
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(Date.now() + 241 * 60_000);
      expect(deliver()!.failed).toBe(1);
    }
    expect(failed()).toMatchObject({ status: 'DEAD_LETTER', attempts: 5, nextRetryAt: null });
    expect(ok('bookings.listAll')[0].calendarSyncStatus).toBe('FAILED');

    gas.state.calendarError = '';
    vi.setSystemTime(Date.now() + 86_400_000);
    expect(deliver()).toEqual({ sent: 0, failed: 0 });
    founder = login(FOUNDER);
    ok('notifications.retry', { notificationId: failed().id });
    expect(ok('notifications.process')).toEqual({ sent: 1, failed: 0 });
    expect(ok('bookings.listAll')[0].calendarSyncStatus).toBe('SYNCED');
  });

  it('keeps email quota back for sign-in codes', () => {
    bookedCandidate();
    gas.state.mailQuota = 15;
    expect(deliver()).toEqual({ sent: 1, failed: 0 }); // calendar only
    expect(mailTo(CANDIDATE)).toHaveLength(0);
    const waiting = ok('notifications.list').filter((n: { status: string }) => n.status === 'PENDING');
    expect(waiting.map((n: { attempts: number }) => n.attempts)).toEqual([0, 0]);
  });

  it('returns a retryable error when the script lock is busy, and changes nothing', () => {
    gas.state.scriptLockHeld = true;
    const res = call('settings.update', { bookingsOpen: false });
    gas.state.scriptLockHeld = false;
    expect(res.error.code).toBe('BUSY_RETRY');
    expect(ok('settings.get').bookingsOpen).toBe(true);
  });

  it('limits a runaway client without locking out steady use', () => {
    const statuses = Array.from({ length: 130 }, () => call('auth.getSession').ok);
    expect(statuses.filter(Boolean)).toHaveLength(120);
    vi.setSystemTime(Date.now() + 60_000);
    for (let i = 0; i < 50; i++) {
      vi.setSystemTime(Date.now() + 5_000);
      expect(call('auth.getSession').ok).toBe(true);
    }
  });

  it('gives the same answer for unknown and known emails, and sends strangers nothing', () => {
    const before = gas.outbox.length;
    expect(ok('auth.requestOtp', { email: 'stranger@example.com' }, null)).toEqual({
      sent: true,
      expiresInSeconds: 600,
    });
    expect(gas.outbox).toHaveLength(before);
  });

  it('caps sign-up email across all strangers', () => {
    ok('settings.update', { registrationMode: 'OPEN_SELF_SIGNUP' });
    const before = gas.outbox.length;
    for (let i = 0; i < 30; i++) ok('auth.requestOtp', { email: `stranger${i}@example.com` }, null);
    expect(gas.outbox.length - before).toBe(20);
  });

  it('hides internal error details', () => {
    gas.props.SPREADSHEET_ID = '';
    const fresh = gas.post({ action: 'bookings.listAll', token: founder, requestId: 'r', payload: null });
    expect(JSON.stringify(fresh)).not.toContain('SPREADSHEET_ID');
  });

  it('installs each trigger once and purges expired sign-in data daily', () => {
    gas.call('initializeDatabase()');
    expect([...gas.triggers].sort()).toEqual(['dailyMaintenance', 'processNotificationQueue']);
    expect(gas.table('users')).toHaveLength(1);
    gas.call('dailyMaintenance()');
    expect(call('auth.getSession').ok).toBe(true);
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    gas.call('dailyMaintenance()');
    expect(gas.table('sessions')).toHaveLength(0);
    expect(gas.table('auth_challenges')).toHaveLength(0);
  });

  it('cuts off a suspended user immediately and returns only safe audit fields', () => {
    const { user } = bookedCandidate();
    const token = login(CANDIDATE);
    ok('users.updateStatus', { userId: user.id, status: 'SUSPENDED' });
    expect(call('auth.getSession', {}, token).error.code).toBe('UNAUTHORIZED');
    expect(ok('audit.listIdentity')[0]).not.toHaveProperty('diffSanitizedJson');
  });
});
