// "Add to calendar" for booking emails.
//
// Three ways to get an interview into someone's calendar, so it works whatever they use:
//   1. a Google Calendar link (opens a pre-filled "new event" page),
//   2. an Outlook link (outlook.live.com, the same for Outlook.com and most Microsoft accounts),
//   3. an invite.ics file attached to the email (Apple Calendar, Outlook desktop, Thunderbird...).
//
// Everything here is pure: it takes the event and returns strings. No network, no database.
// The .ics uses the booking id as its UID, so the "cancelled" email can send a matching CANCEL file
// that removes the event again in apps that support it. Format reference: RFC 5545.

/** One interview as a calendar event. Times are ISO-8601 UTC strings (as stored on slots). */
export interface CalendarEvent {
  /** Stable id: the booking id. The same id is used for the cancel file. */
  uid: string;
  title: string;
  description: string;
  startUtc: string;
  endUtc: string;
  /** Link back to the app (shown in the event). */
  url: string | null;
}

/** An email attachment in the shape Resend expects: base64 content. */
export interface EmailAttachment {
  filename: string;
  content: string;
}

/** 2027-01-02T04:30:00.000Z -> 20270102T043000Z (the compact UTC form calendars use). */
function compactUtc(iso: string): string {
  return new Date(iso)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/** Google Calendar "new event" link, pre-filled with title, times and description. */
export function googleCalendarUrl(e: CalendarEvent): string {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: e.title,
    dates: `${compactUtc(e.startUtc)}/${compactUtc(e.endUtc)}`,
    details: e.url ? `${e.description}\n\n${e.url}` : e.description,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** Outlook (web) "new event" link, pre-filled the same way. */
export function outlookCalendarUrl(e: CalendarEvent): string {
  const params = new URLSearchParams({
    path: '/calendar/action/compose',
    rru: 'addevent',
    subject: e.title,
    startdt: new Date(e.startUtc).toISOString(),
    enddt: new Date(e.endUtc).toISOString(),
    body: e.url ? `${e.description}\n\n${e.url}` : e.description,
  });
  return `https://outlook.live.com/calendar/0/action/compose?${params.toString()}`;
}

/** Escapes text for an .ics value: backslash, semicolon, comma and newlines (RFC 5545 3.3.11). */
function icsText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Folds a content line at 73 characters (the limit is 75 octets; continuation lines start with a space). */
function fold(line: string): string {
  const parts: string[] = [];
  let rest = line;
  while (rest.length > 73) {
    parts.push(rest.slice(0, 73));
    rest = rest.slice(73);
  }
  parts.push(rest);
  return parts.join('\r\n ');
}

/**
 * The .ics text for an event. `method` is PUBLISH for "add this" and CANCEL for "remove this";
 * a CANCEL must carry the same UID and a higher SEQUENCE than the original, so SEQUENCE is a timestamp.
 */
export function icsContent(e: CalendarEvent, method: 'PUBLISH' | 'CANCEL', nowMs = Date.now()): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Mentorship Platform//Interviews//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${e.uid}@mentorship-platform`,
    `SEQUENCE:${Math.floor(nowMs / 1000)}`,
    `DTSTAMP:${compactUtc(new Date(nowMs).toISOString())}`,
    `DTSTART:${compactUtc(e.startUtc)}`,
    `DTEND:${compactUtc(e.endUtc)}`,
    `SUMMARY:${icsText(e.title)}`,
    `DESCRIPTION:${icsText(e.url ? `${e.description}\n\n${e.url}` : e.description)}`,
    ...(e.url ? [`URL:${e.url}`] : []),
    `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
    // A gentle 30-minute alert in apps that honour it (the platform also emails a reminder).
    ...(method === 'PUBLISH'
      ? ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Interview in 30 minutes', 'TRIGGER:-PT30M', 'END:VALARM']
      : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

/** UTF-8 safe base64 (btoa alone only handles Latin-1). */
function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** The invite.ics attachment for an email. */
export function icsAttachment(e: CalendarEvent, method: 'PUBLISH' | 'CANCEL', nowMs = Date.now()): EmailAttachment {
  return {
    filename: method === 'CANCEL' ? 'cancel.ics' : 'invite.ics',
    content: base64Utf8(icsContent(e, method, nowMs)),
  };
}
