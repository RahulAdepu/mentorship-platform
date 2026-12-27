// "Add to calendar" links and the invite.ics file (api/src/services/calendar.ts).
import { describe, expect, it } from 'vitest';
import { googleCalendarUrl, icsAttachment, icsContent, outlookCalendarUrl, type CalendarEvent } from './calendar';

const event: CalendarEvent = {
  uid: 'bkg_123',
  title: 'Mentorship interview with Asha Rao, PhD; Lead',
  description: 'Line one\nLine two',
  startUtc: '2027-01-02T04:30:00.000Z',
  endUtc: '2027-01-02T05:30:00.000Z',
  url: 'https://app.example.com',
};

describe('calendar links', () => {
  it('Google: pre-filled title, compact UTC dates and the app link in the details', () => {
    const url = new URL(googleCalendarUrl(event));
    expect(url.origin + url.pathname).toBe('https://calendar.google.com/calendar/render');
    expect(url.searchParams.get('action')).toBe('TEMPLATE');
    expect(url.searchParams.get('text')).toBe(event.title);
    expect(url.searchParams.get('dates')).toBe('20270102T043000Z/20270102T053000Z');
    expect(url.searchParams.get('details')).toContain('https://app.example.com');
  });

  it('Outlook: pre-filled subject and ISO start/end', () => {
    const url = new URL(outlookCalendarUrl(event));
    expect(url.hostname).toBe('outlook.live.com');
    expect(url.searchParams.get('subject')).toBe(event.title);
    expect(url.searchParams.get('startdt')).toBe('2027-01-02T04:30:00.000Z');
    expect(url.searchParams.get('enddt')).toBe('2027-01-02T05:30:00.000Z');
  });
});

describe('invite.ics', () => {
  const now = Date.parse('2026-12-27T10:00:00Z');

  it('is a valid PUBLISH event with escaped text, CRLF lines and a 30-minute alert', () => {
    const ics = icsContent(event, 'PUBLISH', now);
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('METHOD:PUBLISH');
    expect(ics).toContain('UID:bkg_123@mentorship-platform');
    expect(ics).toContain('DTSTART:20270102T043000Z');
    expect(ics).toContain('DTEND:20270102T053000Z');
    expect(ics).toContain('SUMMARY:Mentorship interview with Asha Rao\\, PhD\\; Lead');
    expect(ics).toContain('TRIGGER:-PT30M');
    // Every physical line is at most 75 characters (long lines are folded).
    for (const line of ics.split('\r\n')) expect(line.length).toBeLessThanOrEqual(75);
  });

  it('a CANCEL has the same UID, a status of CANCELLED and no alert', () => {
    const ics = icsContent(event, 'CANCEL', now);
    expect(ics).toContain('METHOD:CANCEL');
    expect(ics).toContain('UID:bkg_123@mentorship-platform');
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).not.toContain('VALARM');
  });

  it('attaches as base64 that decodes back to the same text (UTF-8 safe)', () => {
    const withAccent = { ...event, title: 'Interview with José ✅' };
    const file = icsAttachment(withAccent, 'PUBLISH', now);
    expect(file.filename).toBe('invite.ics');
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(file.content), (c) => c.charCodeAt(0)));
    expect(decoded).toBe(icsContent(withAccent, 'PUBLISH', now));
    expect(icsAttachment(event, 'CANCEL', now).filename).toBe('cancel.ics');
  });
});
