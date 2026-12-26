import { describe, expect, it } from 'vitest';
import {
  appUrlFrom,
  escapeHtml,
  formatInterviewTime,
  reminderSkipReason,
  renderBookingEmail,
  type BookingEmailContext,
} from './booking-email';

// Saturday 2 Jan 2027, 10:00 AM IST = 04:30 UTC = Friday 1 Jan, 11:30 PM in New York (EST).
const START = '2027-01-02T04:30:00.000Z';
const END = '2027-01-02T05:30:00.000Z';

function ctx(over: Partial<BookingEmailContext> = {}): BookingEmailContext {
  return {
    bookingId: 'bkg_1',
    status: 'CONFIRMED',
    createdAt: '2026-12-20T00:00:00.000Z',
    topicNote: '',
    startUtc: START,
    endUtc: END,
    durationMin: 60,
    candidateName: 'Asha Rao',
    candidateEmail: 'asha@test.com',
    candidateTz: 'Asia/Kolkata',
    interviewerName: null,
    interviewerEmail: null,
    interviewerTz: null,
    ...over,
  };
}

describe('formatInterviewTime', () => {
  it('shows IST and the other zone with its own date when they differ', () => {
    const t = formatInterviewTime(START, END, 'America/New_York');
    expect(t.ist).toBe('Saturday, January 2, 2027 · 10–11 AM IST');
    expect(t.local).toBe('Fri, Jan 1 · 11:30 PM–12:30 AM (+1) EST');
    expect(t.short).toBe('Sat, Jan 2 · 10–11 AM IST');
  });

  it('uses the same range style as the web app', () => {
    // 45-minute slot, shared AM/PM, :00 dropped; crossing noon keeps both periods.
    expect(formatInterviewTime('2027-01-02T04:00:00.000Z', '2027-01-02T04:45:00.000Z').short).toBe(
      'Sat, Jan 2 · 9:30–10:15 AM IST',
    );
    expect(formatInterviewTime('2027-01-02T06:00:00.000Z', '2027-01-02T07:00:00.000Z').ist).toBe(
      'Saturday, January 2, 2027 · 11:30 AM–12:30 PM IST',
    );
    expect(formatInterviewTime('2027-01-02T09:30:00.000Z', '2027-01-02T10:30:00.000Z', 'America/Toronto').local).toBe(
      'Sat, Jan 2 · 4:30–5:30 AM EST',
    );
  });

  it('omits the second time for India and for unknown zones', () => {
    expect(formatInterviewTime(START, END, 'Asia/Kolkata').local).toBeNull();
    expect(formatInterviewTime(START, END, 'Asia/Calcutta').local).toBeNull();
    expect(formatInterviewTime(START, END, 'Not/AZone').local).toBeNull();
    expect(formatInterviewTime(START, END, null).local).toBeNull();
  });

  it('handles half-hour-off and day-ahead zones', () => {
    expect(formatInterviewTime(START, END, 'Europe/London').local).toBe('Sat, Jan 2 · 4:30–5:30 AM GMT');
    expect(formatInterviewTime(START, END, 'Asia/Tokyo').local).toMatch(/^Sat, Jan 2 · 1:30–2:30 PM \S+$/);
  });
});

describe('renderBookingEmail', () => {
  it('candidate confirmation: name, IST + own time, duration, interviewer, link', () => {
    const e = renderBookingEmail(
      'booking.confirmed',
      ctx({ candidateTz: 'America/New_York', interviewerName: 'Ivy Iyer', interviewerEmail: 'ivy@test.com' }),
      'CANDIDATE',
      'https://app.example.com',
    )!;
    expect(e.subject).toBe('Interview confirmed: Sat, Jan 2 · 10–11 AM IST');
    expect(e.text).toContain('Hi Asha Rao,');
    expect(e.text).toContain('When: Saturday, January 2, 2027 · 10–11 AM IST');
    expect(e.text).toContain('Your time: Fri, Jan 1 · 11:30 PM–12:30 AM (+1) EST');
    expect(e.text).toContain('Duration: 60 minutes');
    expect(e.text).toContain('Interviewer: Ivy Iyer');
    expect(e.text).toContain('https://app.example.com');
    expect(e.html).toContain('<a href="https://app.example.com">');
    expect(e.html).toContain('10–11 AM IST');
  });

  it('says the interviewer is to be assigned and drops the second time for IST users', () => {
    const e = renderBookingEmail('booking.confirmed', ctx(), 'CANDIDATE', null)!;
    expect(e.text).toContain('Interviewer: To be assigned');
    expect(e.text).not.toContain('Your time');
    expect(e.text).toContain('Reschedule or cancel in the app before the cutoff.');
  });

  it("interviewer emails use the interviewer's zone and name the candidate", () => {
    const e = renderBookingEmail(
      'interviewer.assigned',
      ctx({
        interviewerName: 'Ivy',
        interviewerEmail: 'ivy@test.com',
        interviewerTz: 'Europe/London',
        topicNote: 'System design',
      }),
      'INTERVIEWER',
      null,
    )!;
    expect(e.subject).toBe('Interview assigned: Asha Rao, Sat, Jan 2 · 10–11 AM IST');
    expect(e.text).toContain('Hi Ivy,');
    expect(e.text).toContain('Candidate: Asha Rao');
    expect(e.text).toContain('Your time: Sat, Jan 2 · 4:30–5:30 AM GMT');
    expect(e.text).toContain('Candidate note: System design');
  });

  it('escapes user-provided text in HTML and keeps subjects on one line', () => {
    const e = renderBookingEmail(
      'booking.reminder',
      ctx({ candidateName: '<script>x</script> & "Bob"\r\nBcc: evil@x.com' }),
      'CANDIDATE',
      null,
      new Date(START).getTime() - 2 * 3600_000,
    )!;
    expect(e.html).not.toContain('<script>');
    expect(e.html).toContain('&lt;script&gt;x&lt;/script&gt; &amp; &quot;Bob&quot;');
    expect(e.subject).not.toMatch(/[\r\n]/);
    expect(e.text).toContain('starts in about 2 hours');
    expect(escapeHtml(`'`)).toBe('&#39;');
  });

  it('notes when a queued confirmation was superseded', () => {
    const e = renderBookingEmail('booking.confirmed', ctx({ status: 'RESCHEDULED' }), 'CANDIDATE', null)!;
    expect(e.text).toMatch(/since been moved/);
  });

  it('returns null for non-booking templates', () => {
    expect(renderBookingEmail('user.invited', ctx(), 'CANDIDATE', null)).toBeNull();
  });
});

describe('reminderSkipReason', () => {
  const before = new Date(START).getTime() - 3600_000;
  it('accepts a confirmed booking at the queued time', () => {
    expect(reminderSkipReason(ctx(), 'CANDIDATE', 'asha@test.com', START, before)).toBeNull();
  });
  it('skips cancelled, moved, started and reassigned bookings', () => {
    expect(reminderSkipReason(ctx({ status: 'CANCELLED' }), 'CANDIDATE', 'a', START, before)).toMatch(/CANCELLED/);
    expect(reminderSkipReason(ctx(), 'CANDIDATE', 'a', '2027-01-09T04:30:00.000Z', before)).toMatch(/time/);
    expect(reminderSkipReason(ctx(), 'CANDIDATE', 'a', START, new Date(START).getTime())).toMatch(/started/);
    expect(
      reminderSkipReason(ctx({ interviewerEmail: 'new@test.com' }), 'INTERVIEWER', 'old@test.com', START, before),
    ).toMatch(/interviewer/);
    expect(
      reminderSkipReason(ctx({ interviewerEmail: 'Ivy@Test.com' }), 'INTERVIEWER', 'ivy@test.com', START, before),
    ).toBeNull();
  });
});

describe('appUrlFrom', () => {
  it('prefers APP_URL, falls back to the first http(s) CORS origin, ignores *', () => {
    expect(appUrlFrom({ APP_URL: 'https://a.example/', CORS_ORIGIN: 'https://b.example' })).toBe('https://a.example');
    expect(appUrlFrom({ CORS_ORIGIN: 'https://b.example,https://c.example' })).toBe('https://b.example');
    expect(appUrlFrom({ CORS_ORIGIN: '*' })).toBeNull();
    expect(appUrlFrom({ APP_URL: 'javascript:alert(1)' })).toBeNull();
  });
});
