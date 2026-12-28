/**
 * Every email template: renders HTML + text, escapes hostile input, links to the app, and shows
 * codes. Set EMAIL_PREVIEW_DIR to also write each email as an .html file to eyeball
 * (see docs/EMAILS.md):  EMAIL_PREVIEW_DIR=./tmp-emails npx vitest run api/src/services/email-templates.test.ts
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderEmail, type RenderedEmail } from './email-layout';
import { BOOKING_TEMPLATES, renderBookingEmail, type BookingEmailContext } from './booking-email';
import { renderAccessCodeEmail, renderAlreadyMemberEmail, renderGenericEmail, renderOtpEmail } from './system-emails';
import { renderApprovedEmail, renderDeniedEmail, renderDigestEmail } from './access-requests';

const APP = 'https://app.example.com';
const EVIL = '<img src=x onerror=alert(1)>';
const START = '2027-01-02T04:30:00.000Z';
const END = '2027-01-02T05:30:00.000Z';

const ctx: BookingEmailContext = {
  bookingId: 'bkg_1',
  status: 'CONFIRMED',
  createdAt: '2026-12-20T00:00:00.000Z',
  topicNote: EVIL,
  startUtc: START,
  endUtc: END,
  durationMin: 60,
  candidateName: EVIL,
  candidateEmail: 'a@test.com',
  candidateTz: 'America/New_York',
  interviewerName: EVIL,
  interviewerEmail: 'i@test.com',
  interviewerTz: 'Europe/London',
};

const deniedRow = {
  fullName: EVIL,
  noteShared: true,
  decisionNote: EVIL,
  decidedAt: '2026-12-01T00:00:00.000Z',
} as Parameters<typeof renderDeniedEmail>[0];

/** name -> email, for every template the platform sends. */
function allEmails(): Array<[string, RenderedEmail, { code?: string }]> {
  const out: Array<[string, RenderedEmail, { code?: string }]> = [];
  for (const t of BOOKING_TEMPLATES) {
    for (const role of ['CANDIDATE', 'INTERVIEWER'] as const) {
      out.push([
        `${t}.${role.toLowerCase()}`,
        renderBookingEmail(t, ctx, role, APP, Date.parse(START) - 7200_000)!,
        {},
      ]);
    }
  }
  for (const t of [
    'user.invited',
    'waitlist.offered',
    'switch.rejected',
    'swap.requested',
    'swap.declined',
    'evaluation.published',
    'ops.backup_failed',
    'x.unknown',
  ]) {
    out.push([`generic.${t}`, renderGenericEmail(t, APP), {}]);
  }
  out.push(['auth.otp', renderOtpEmail('123456', { email: 'a@test.com', name: EVIL }, APP), { code: '123456' }]);
  out.push(['access.code', renderAccessCodeEmail('654321', 'a@test.com', APP), { code: '654321' }]);
  out.push(['access.already-member', renderAlreadyMemberEmail('a@test.com', APP), {}]);
  out.push(['access.digest', renderDigestEmail(3, APP), {}]);
  out.push(['access.approved', renderApprovedEmail(EVIL, APP), {}]);
  out.push(['access.denied', renderDeniedEmail(deniedRow), {}]);
  return out;
}

describe('every email template', () => {
  const emails = allEmails();

  it('covers every booking template and renders both parts', () => {
    expect(emails.length).toBeGreaterThanOrEqual(20);
    for (const [name, e] of emails) {
      expect(e.subject, name).toBeTruthy();
      expect(e.subject, name).not.toMatch(/[\r\n]/);
      expect(e.text.length, name).toBeGreaterThan(40);
      expect(e.html, name).toMatch(/^<!DOCTYPE html>/);
      expect(e.html, name).toContain('prefers-color-scheme: dark');
      expect(e.html + e.text, name).not.toMatch(/Made with care|Built by/); // no credit line in the footer
      expect(e.html + e.text, name).not.toMatch(/(rahul|adepu)[\w.]*@/i); // never publish a personal address
      expect((e.text.match(/!/g) ?? []).length, name).toBeLessThanOrEqual(1);
    }
  });

  it('adds "Add to calendar" links and an invite.ics to emails about a confirmed interview', () => {
    for (const template of ['booking.confirmed', 'booking.rescheduled', 'interviewer.assigned']) {
      for (const role of ['CANDIDATE', 'INTERVIEWER'] as const) {
        if (template === 'interviewer.assigned' && role === 'CANDIDATE') continue;
        const e = renderBookingEmail(template, ctx, role, APP)!;
        expect(e.text, template).toContain('Add to Google Calendar: https://calendar.google.com/');
        expect(e.text, template).toContain('Add to Outlook: https://outlook.live.com/');
        expect(e.html, template).toContain('href="https://calendar.google.com/calendar/render?');
        expect(
          e.attachments?.map((a) => a.filename),
          template,
        ).toEqual(['invite.ics']);
        expect(atob(e.attachments![0]!.content), template).toContain('METHOD:PUBLISH');
      }
    }
    // A cancellation carries a CANCEL file with the same booking UID and no "add" links.
    const cancelled = renderBookingEmail('booking.cancelled', { ...ctx, status: 'CANCELLED' }, 'CANDIDATE', APP)!;
    expect(cancelled.text).not.toContain('Add to Google Calendar');
    expect(cancelled.attachments?.map((a) => a.filename)).toEqual(['cancel.ics']);
    expect(atob(cancelled.attachments![0]!.content)).toContain(`UID:${ctx.bookingId}@mentorship-platform`);
    // An email about a booking that has since been moved does not offer to add the old time.
    const stale = renderBookingEmail('booking.confirmed', { ...ctx, status: 'RESCHEDULED' }, 'CANDIDATE', APP)!;
    expect(stale.attachments).toBeUndefined();
    expect(stale.text).not.toContain('Add to Google Calendar');
  });

  it('escapes hostile names, notes and reasons in the HTML', () => {
    for (const [name, e] of emails) {
      expect(e.html, name).not.toContain('<img src=x');
      expect(e.html, name).not.toContain('onerror=alert(1)>');
    }
    const b = renderBookingEmail('booking.confirmed', ctx, 'INTERVIEWER', APP)!;
    expect(b.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('links to the app wherever there is a button, and degrades without one', () => {
    for (const [name, e] of emails) {
      if (name === 'access.denied' || name.startsWith('auth.') || name === 'access.code') continue;
      expect(e.text, name).toContain(APP);
      expect(e.html, name).toContain(`href="${APP}`);
    }
    const noLink = renderBookingEmail('booking.confirmed', ctx, 'CANDIDATE', null)!;
    expect(noLink.html).not.toMatch(/href="https:\/\/app/);
    expect(noLink.text).toContain('Open my bookings.');
  });

  it('shows the code big, near the top, with the expiry and the ignore line', () => {
    for (const [name, e, { code }] of emails) {
      if (!code) continue;
      expect(e.text, name).toMatch(new RegExp(`code is: ${code}`));
      expect(e.html, name).toContain(`>${code}</div>`);
      expect(e.html, name).toContain('monospace');
      expect(e.html.indexOf(code), name).toBeLessThan(e.html.indexOf('For your protection'));
      expect(e.text, name).toContain('10 minutes');
      expect(e.text, name).toMatch(/ignore this email/);
    }
  });

  it('keeps booking facts: duration, own time zone, interviewer fallback', () => {
    const c = renderBookingEmail('booking.confirmed', { ...ctx, interviewerName: null }, 'CANDIDATE', APP)!;
    expect(c.text).toContain('Duration: 60 minutes');
    expect(c.text).toContain('Interviewer: To be assigned');
    expect(c.text).toMatch(/Your time: .* EST/);
    expect(c.text).toContain('about 2 hours before');
  });

  it('shows the brand logo from the app site, and only the name when there is no app URL', () => {
    const base = { subject: 's', preheader: 'p', heading: 'h', intro: ['i'], reason: 'r' };
    const withApp = renderEmail({ ...base, appUrl: 'https://app.example.com/some/path' });
    expect(withApp.html).toContain('<img src="https://app.example.com/brand/email-logo.png"');
    expect(withApp.html).toContain('Mentorship Platform</span>');
    const without = renderEmail(base);
    expect(without.html).not.toContain('<img');
    expect(without.html).toContain('Mentorship Platform</span>');
    expect(renderEmail({ ...base, appUrl: 'javascript:alert(1)' }).html).not.toContain('<img');
  });

  it('refuses non-http(s) links', () => {
    const e = renderEmail({
      subject: 's',
      preheader: 'p',
      heading: 'h',
      intro: ['i'],
      cta: { label: 'go', url: 'javascript:alert(1)' },
      reason: 'r',
    });
    expect(e.html).not.toContain('javascript:');
  });

  it('writes HTML previews when EMAIL_PREVIEW_DIR is set', () => {
    const dir = process.env.EMAIL_PREVIEW_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    for (const [name, e] of emails) {
      writeFileSync(join(dir, `${name}.html`), e.html);
      writeFileSync(join(dir, `${name}.txt`), `Subject: ${e.subject}\n\n${e.text}\n`);
    }
  });
});
