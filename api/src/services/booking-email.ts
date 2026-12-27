/**
 * Booking emails with real details: who, when (IST plus the recipient's own time zone), how long,
 * with whom, and a link back to the app. Details are looked up when the email is sent, from the
 * booking row the notification points at. A booking's slot time never changes (a reschedule or
 * switch creates a new booking on the new slot), so this is always the time that was booked.
 */
import { eq, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';
import {
  IST_ZONE,
  formatDay,
  formatSlot,
  formatTimeRange,
  isIndiaTimeZone,
  safeTimeZone,
  zoneAbbr,
} from '../../../shared/datetime';
import { escapeHtml, oneLine, renderEmail, type RenderedEmail } from './email-layout';
import { googleCalendarUrl, icsAttachment, outlookCalendarUrl, type CalendarEvent } from './calendar';

export type RecipientRole = 'CANDIDATE' | 'INTERVIEWER';

export interface BookingEmailContext {
  bookingId: string;
  status: string;
  createdAt: string;
  topicNote: string;
  startUtc: string;
  endUtc: string;
  durationMin: number;
  candidateName: string;
  candidateEmail: string;
  candidateTz: string;
  interviewerName: string | null;
  interviewerEmail: string | null;
  interviewerTz: string | null;
}

/** Templates rendered from a booking (payload.entityId is the booking id). */
export const BOOKING_TEMPLATES = new Set([
  'booking.confirmed',
  'booking.rescheduled',
  'booking.cancelled',
  'booking.reminder',
  'interviewer.assigned',
]);

const cand = alias(schema.users, 'mail_cand');
const intv = alias(schema.users, 'mail_intv');
const slot = schema.interviewSlots;

function bookingEmailQuery(db: DrizzleDb, where: SQL) {
  return db
    .select({
      bookingId: schema.bookings.id,
      status: schema.bookings.status,
      createdAt: schema.bookings.createdAt,
      topicNote: schema.bookings.topicNote,
      startUtc: slot.startUtc,
      endUtc: slot.endUtc,
      durationMin: slot.durationMin,
      candidateName: cand.fullName,
      candidateEmail: cand.email,
      candidateTz: cand.timezone,
      interviewerName: intv.fullName,
      interviewerEmail: intv.email,
      interviewerTz: intv.timezone,
    })
    .from(schema.bookings)
    .innerJoin(slot, eq(schema.bookings.slotId, slot.id))
    .innerJoin(cand, eq(schema.bookings.candidateId, cand.id))
    .leftJoin(intv, eq(schema.bookings.interviewerId, intv.id))
    .where(where);
}

type ContextRow = Awaited<ReturnType<ReturnType<typeof bookingEmailQuery>['all']>>[number];
const toContext = (row: ContextRow): BookingEmailContext => ({
  ...row,
  topicNote: row.topicNote ?? '',
  durationMin: Number(row.durationMin),
});

export async function loadBookingEmailContext(db: DrizzleDb, bookingId: string): Promise<BookingEmailContext | null> {
  const row = await bookingEmailQuery(db, eq(schema.bookings.id, bookingId)).get();
  return row ? toContext(row) : null;
}

/** Contexts for many bookings in one query (the ids go in as one JSON parameter). */
export async function loadBookingEmailContexts(
  db: DrizzleDb,
  bookingIds: string[],
): Promise<Map<string, BookingEmailContext>> {
  const ids = [...new Set(bookingIds)];
  if (!ids.length) return new Map();
  const rows = await bookingEmailQuery(
    db,
    sql`${schema.bookings.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
  ).all();
  return new Map(rows.map((r) => [r.bookingId, toContext(r)]));
}

// ── Time formatting (shared/datetime.ts: the web app shows the same ranges) ──

export interface InterviewTime {
  /** "Saturday, January 2, 2027 · 9–10 AM IST" */
  ist: string;
  /** "Fri, Jan 1 · 10:30–11:30 PM EST", or null when the zone shows the same day and time as IST. */
  local: string | null;
  /** "Sat, Jan 2 · 9–10 AM IST" for subject lines. */
  short: string;
}

export function formatInterviewTime(startUtc: string, endUtc: string, timeZone?: string | null): InterviewTime {
  const tz = safeTimeZone(timeZone);
  const istRange = formatTimeRange(startUtc, endUtc, IST_ZONE);
  const local = formatSlot(startUtc, endUtc, tz);
  const sameAsIst = isIndiaTimeZone(tz) || local === formatSlot(startUtc, endUtc, IST_ZONE);
  return {
    ist: `${formatDay(startUtc, IST_ZONE, 'long')} · ${istRange} IST`,
    local: sameAsIst ? null : `${local} ${zoneAbbr(tz, startUtc)}`,
    short: `${formatDay(startUtc, IST_ZONE)} · ${istRange} IST`,
  };
}

/** "about 2 hours", "about 45 minutes" */
function untilText(startUtc: string, nowMs: number): string {
  const min = Math.max(0, Math.round((new Date(startUtc).getTime() - nowMs) / 60_000));
  if (min >= 90) {
    const h = Math.round(min / 60);
    return `about ${h} hour${h === 1 ? '' : 's'}`;
  }
  if (min >= 55) return 'about 1 hour';
  const m = Math.max(5, Math.round(min / 5) * 5);
  return `about ${m} minutes`;
}

// ── Rendering (layout and escaping live in email-layout.ts) ─────────────────

export { escapeHtml, type RenderedEmail };

/** Details rows shared by every booking email: who, when (IST + own zone), how long. */
function detailRows(
  ctx: BookingEmailContext,
  time: InterviewTime,
  isInterviewer: boolean,
  candidateName: string,
  interviewerName: string,
): Array<[string, string]> {
  const rows: Array<[string, string]> = [['When', time.ist]];
  if (time.local) rows.push(['Your time', time.local]);
  rows.push(['Duration', `${ctx.durationMin} minutes`]);
  if (isInterviewer) {
    rows.unshift(['Candidate', candidateName]);
    const topic = oneLine(ctx.topicNote, 300);
    if (topic) rows.push(['Candidate note', topic]);
  } else {
    rows.push(['Interviewer', interviewerName || 'To be assigned']);
  }
  return rows;
}

const SIGN_OFF = 'Rooting for you,\nThe Mentorship Platform team';
const BOOKING_REASON = 'You are getting this email because of an interview on the Mentorship Platform.';

/**
 * The interview as a calendar event, from the recipient's point of view: candidates see
 * "Mentorship interview with Asha Rao", interviewers see "Mentorship interview: Ravi Kumar".
 */
function calendarEvent(
  ctx: BookingEmailContext,
  isInterviewer: boolean,
  candidateName: string,
  interviewerName: string,
  appUrl: string | null,
): CalendarEvent {
  return {
    uid: ctx.bookingId,
    title: isInterviewer
      ? `Mentorship interview: ${candidateName}`
      : `Mentorship interview${interviewerName ? ` with ${interviewerName}` : ''}`,
    description: isInterviewer
      ? `Interview with ${candidateName} on the Mentorship Platform.`
      : 'Your mentorship interview on the Mentorship Platform. Reschedule or cancel in the app.',
    startUtc: ctx.startUtc,
    endUtc: ctx.endUtc,
    url: appUrl,
  };
}

/** "Add to calendar" links shown under the button: Google and Outlook (the .ics covers everything else). */
function calendarLinks(event: CalendarEvent): Array<{ label: string; url: string }> {
  return [
    { label: 'Add to Google Calendar', url: googleCalendarUrl(event) },
    { label: 'Add to Outlook', url: outlookCalendarUrl(event) },
  ];
}

/** One line telling people what the attached file is for. */
const ICS_TIP = 'Using Apple Calendar or another app? Open the attached invite.ics to add it.';

/**
 * Render a booking email for one recipient. `role` picks the wording and whose time zone is shown
 * next to IST. Superseded bookings (rescheduled/cancelled since the email was queued) still render,
 * with a note, because confirmations are a record of what happened; reminders are filtered out
 * before rendering (see reminderSkipReason).
 */
export function renderBookingEmail(
  template: string,
  ctx: BookingEmailContext,
  role: RecipientRole,
  appUrl: string | null,
  nowMs = Date.now(),
): RenderedEmail | null {
  const isInterviewer = role === 'INTERVIEWER';
  const time = formatInterviewTime(ctx.startUtc, ctx.endUtc, isInterviewer ? ctx.interviewerTz : ctx.candidateTz);
  const candidateName = oneLine(ctx.candidateName, 120) || 'Candidate';
  const interviewerName = ctx.interviewerName ? oneLine(ctx.interviewerName, 120) : '';
  const greetingName = isInterviewer ? interviewerName : candidateName;
  // Calendar extras for emails about an interview that is (still) on: links plus an invite.ics.
  const event = calendarEvent(ctx, isInterviewer, candidateName, interviewerName, appUrl);
  const addToCalendar = ctx.status === 'CONFIRMED' ? calendarLinks(event) : [];
  const invite = ctx.status === 'CONFIRMED' ? [icsAttachment(event, 'PUBLISH', nowMs)] : undefined;

  const superseded =
    ctx.status === 'RESCHEDULED'
      ? 'Update: this booking has since been moved to a new time. Check the app for your current interview.'
      : ctx.status === 'CANCELLED'
        ? 'Update: this booking has since been cancelled. Check the app for details.'
        : undefined;
  const base = {
    greeting: greetingName ? `Hi ${greetingName},` : 'Hi,',
    rows: detailRows(ctx, time, isInterviewer, candidateName, interviewerName),
    reason: BOOKING_REASON,
    outro: [SIGN_OFF],
    appUrl,
  };
  const cta = (label: string) => ({ label, url: appUrl });
  const schedule = cta('Open your schedule');

  switch (template) {
    case 'booking.confirmed':
      return renderEmail({
        ...base,
        subject: isInterviewer
          ? `Interview confirmed: ${candidateName}, ${time.short}`
          : `Interview confirmed: ${time.short} ✅`,
        preheader: isInterviewer
          ? 'It is on your schedule. Details below.'
          : 'We will send a reminder about 2 hours before you start.',
        heading: isInterviewer ? 'Locked in ✅' : "You're locked in ✅",
        intro: isInterviewer
          ? [`An interview with ${candidateName} is confirmed. Here are the details.`]
          : [
              'Your mentorship interview is confirmed. Nothing else to do: we will handle the rest and send a reminder about 2 hours before you start.',
            ],
        note: superseded,
        cta: isInterviewer ? schedule : cta('Open my bookings'),
        links: isInterviewer ? addToCalendar : [...addToCalendar, { label: 'Reschedule or cancel', url: appUrl }],
        attachments: invite,
        tips: isInterviewer
          ? undefined
          : {
              title: 'How to prepare',
              items: [
                ...(invite ? [ICS_TIP] : []),
                'Plans changed? Reschedule or cancel in the app before the cutoff.',
                'Find a quiet spot with a stable connection.',
                'Jot down the topics you want feedback on.',
              ],
            },
      });
    case 'booking.rescheduled':
      return renderEmail({
        ...base,
        subject: `Interview moved: ${time.short} 🔄`,
        preheader: 'Please update your calendar.',
        heading: 'New time, same plan',
        intro: isInterviewer
          ? [`The interview with ${candidateName} has a new time. Please update your calendar.`]
          : ['Your mentorship interview has a new time. Please update your calendar.'],
        note: superseded,
        cta: isInterviewer ? schedule : cta('Open my bookings'),
        links: addToCalendar,
        attachments: invite,
        outro: invite ? [ICS_TIP, SIGN_OFF] : [SIGN_OFF],
      });
    case 'booking.reminder':
      return renderEmail({
        ...base,
        subject: isInterviewer
          ? `Reminder: interview with ${candidateName} at ${time.short}`
          : `Reminder: your interview starts at ${time.short}`,
        preheader: `Starting in ${untilText(ctx.startUtc, nowMs)}.`,
        heading: 'Almost showtime ⏰',
        intro: isInterviewer
          ? [`Your interview with ${candidateName} starts in ${untilText(ctx.startUtc, nowMs)}.`]
          : [`Your mentorship interview starts in ${untilText(ctx.startUtc, nowMs)}. Deep breath, you have got this.`],
        cta: isInterviewer ? schedule : cta('Open my bookings'),
      });
    case 'booking.cancelled':
      return renderEmail({
        ...base,
        subject: isInterviewer
          ? `Interview removed from your schedule: ${candidateName}, ${time.short}`
          : `Interview cancelled: ${time.short}`,
        preheader: isInterviewer
          ? 'This interview is no longer on your schedule.'
          : 'No stress, you can book a new time.',
        heading: isInterviewer ? 'Off your schedule' : 'This one is cancelled',
        intro: isInterviewer
          ? [`The interview with ${candidateName} below was cancelled or moved and is no longer on your schedule.`]
          : [
              'Your mentorship interview below has been cancelled. No stress, you can pick a new time whenever you are ready.',
            ],
        cta: isInterviewer ? schedule : cta('Book a new time'),
        // Removes the event in calendar apps where it was added from our invite.ics.
        attachments: [icsAttachment(event, 'CANCEL', nowMs)],
      });
    case 'interviewer.assigned':
      return renderEmail({
        ...base,
        subject: `Interview assigned: ${candidateName}, ${time.short}`,
        preheader: 'It is on your schedule now.',
        heading: 'You have a new interview',
        intro: [`You have been assigned an interview with ${candidateName}. Here is what is coming up.`],
        note: superseded,
        cta: schedule,
        links: addToCalendar,
        attachments: invite,
        outro: invite ? [ICS_TIP, SIGN_OFF] : [SIGN_OFF],
      });
    default:
      return null;
  }
}

/** Why a queued reminder must not be sent any more, or null if it is still valid. */
export function reminderSkipReason(
  ctx: BookingEmailContext,
  role: RecipientRole,
  recipientEmail: string,
  payloadStartUtc: string | undefined,
  nowMs = Date.now(),
): string | null {
  if (ctx.status !== 'CONFIRMED') return `booking is ${ctx.status}`;
  if (payloadStartUtc && payloadStartUtc !== ctx.startUtc) return 'booking time changed';
  if (new Date(ctx.startUtc).getTime() <= nowMs) return 'interview already started';
  if (role === 'INTERVIEWER' && (ctx.interviewerEmail ?? '').toLowerCase() !== recipientEmail.toLowerCase()) {
    return 'interviewer changed';
  }
  return null;
}

/** Link target for "open the app": APP_URL, else the (single, http/https) CORS origin. */
export function appUrlFrom(env: { APP_URL?: string; CORS_ORIGIN?: string }): string | null {
  for (const candidate of [env.APP_URL, env.CORS_ORIGIN?.split(',')[0]]) {
    const value = candidate?.trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' || url.protocol === 'http:') return value.replace(/\/+$/, '');
    } catch {
      /* not a URL (e.g. "*") */
    }
  }
  return null;
}
