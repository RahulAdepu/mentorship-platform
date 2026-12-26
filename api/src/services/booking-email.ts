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

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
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

// ── Rendering ───────────────────────────────────────────────────────────────

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** One line of user-provided text for a plain-text body or subject (no line breaks). */
function oneLine(value: string, max = 200): string {
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, max);
}

interface EmailModel {
  subject: string;
  greeting: string;
  intro: string;
  rows: Array<[string, string]>;
  note?: string;
  action?: string;
}

function toEmail(model: EmailModel, appUrl: string | null): RenderedEmail {
  const text = [
    model.greeting,
    '',
    model.intro,
    '',
    ...model.rows.map(([k, v]) => `${k}: ${v}`),
    ...(model.note ? ['', model.note] : []),
    ...(model.action ? ['', appUrl ? `${model.action}: ${appUrl}` : `${model.action}.`] : []),
  ].join('\n');

  const rowsHtml = model.rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:4px 16px 4px 0;color:#555;vertical-align:top">${escapeHtml(k)}</td>` +
        `<td style="padding:4px 0">${escapeHtml(v)}</td></tr>`,
    )
    .join('');
  const html =
    `<!DOCTYPE html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.5">` +
    `<p>${escapeHtml(model.greeting)}</p>` +
    `<p>${escapeHtml(model.intro)}</p>` +
    `<table style="border-collapse:collapse">${rowsHtml}</table>` +
    (model.note ? `<p><strong>${escapeHtml(model.note)}</strong></p>` : '') +
    (model.action
      ? appUrl
        ? `<p><a href="${escapeHtml(appUrl)}">${escapeHtml(model.action)}</a></p>`
        : `<p>${escapeHtml(model.action)}.</p>`
      : '') +
    `</body></html>`;

  return { subject: oneLine(model.subject, 180), text, html };
}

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

  const superseded =
    ctx.status === 'RESCHEDULED'
      ? 'Update: this booking has since been moved to a new time. Check the app for your current interview.'
      : ctx.status === 'CANCELLED'
        ? 'Update: this booking has since been cancelled. Check the app for details.'
        : undefined;
  const base = { greeting: greetingName ? `Hi ${greetingName},` : 'Hi,', rows };

  switch (template) {
    case 'booking.confirmed':
      return toEmail(
        {
          ...base,
          subject: isInterviewer
            ? `Interview confirmed: ${candidateName}, ${time.short}`
            : `Interview confirmed: ${time.short}`,
          intro: isInterviewer
            ? `An interview with ${candidateName} is confirmed.`
            : 'Your mentorship interview is confirmed.',
          note: superseded,
          action: isInterviewer ? 'Open your schedule' : 'Reschedule or cancel in the app before the cutoff',
        },
        appUrl,
      );
    case 'booking.rescheduled':
      return toEmail(
        {
          ...base,
          subject: `Interview moved: ${time.short}`,
          intro: isInterviewer
            ? `The interview with ${candidateName} has a new time.`
            : 'Your mentorship interview has a new time.',
          note: superseded,
          action: isInterviewer ? 'Open your schedule' : 'View your booking',
        },
        appUrl,
      );
    case 'booking.reminder':
      return toEmail(
        {
          ...base,
          subject: isInterviewer
            ? `Reminder: interview with ${candidateName} at ${time.short}`
            : `Reminder: your interview starts at ${time.short}`,
          intro: isInterviewer
            ? `Your interview with ${candidateName} starts in ${untilText(ctx.startUtc, nowMs)}.`
            : `Your mentorship interview starts in ${untilText(ctx.startUtc, nowMs)}.`,
          action: isInterviewer ? 'Open your schedule' : 'Open the app',
        },
        appUrl,
      );
    case 'booking.cancelled':
      return toEmail(
        {
          ...base,
          subject: isInterviewer
            ? `Interview removed from your schedule: ${candidateName}, ${time.short}`
            : `Interview cancelled: ${time.short}`,
          intro: isInterviewer
            ? `The interview with ${candidateName} below was cancelled or moved and is no longer on your schedule.`
            : 'Your mentorship interview below has been cancelled.',
          action: isInterviewer ? 'Open your schedule' : 'Book a new time in the app',
        },
        appUrl,
      );
    case 'interviewer.assigned':
      return toEmail(
        {
          ...base,
          subject: `Interview assigned: ${candidateName}, ${time.short}`,
          intro: `You have been assigned an interview with ${candidateName}.`,
          note: superseded,
          action: 'Open your schedule',
        },
        appUrl,
      );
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
