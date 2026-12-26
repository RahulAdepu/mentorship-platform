import { formatHourOfDay, formatIstMinutesRange, type HourCycle } from './datetime';

export interface BreakWindow {
  id: string;
  label: string;
  startMinuteIst: number; // minutes from 00:00 IST, e.g. 13 * 60 = 780 for 1:00 PM
  endMinuteIst: number;
}

export interface GeneratedSlot {
  dateIst: string;
  startUtc: string;
  endUtc: string;
  durationMin: 45 | 60;
  bufferMin: number;
  capacity: number;
  slotType: 'INTERVIEW' | 'BREAK';
  label: string;
  status: 'OPEN' | 'BLOCKED';
  bookingDeadlineUtc: string;
}

const IST_OFFSET_MINUTES = 330; // UTC+05:30, India does not observe DST.
const DATE_IST_RE = /^\d{4}-\d{2}-\d{2}$/;

export const DEFAULT_PANEL_BREAKS: readonly BreakWindow[] = [
  { id: 'brk_morning', label: 'Morning Tea Break', startMinuteIst: 11 * 60, endMinuteIst: 11 * 60 + 15 },
  { id: 'brk_lunch', label: 'Lunch Break', startMinuteIst: 13 * 60, endMinuteIst: 14 * 60 },
  { id: 'brk_evening', label: 'Evening Break', startMinuteIst: 17 * 60, endMinuteIst: 17 * 60 + 15 },
];

export function parseHHMMToMinutes(hhmm: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export const BREAK_LABEL_MAX = 40;

export interface BreakDraft {
  label: string;
  /** "HH:MM" IST, as a time input gives it. */
  start: string;
  end: string;
}

/**
 * Checks a break being added or edited in the template editor: a label (trimmed, at most 40
 * characters), an end after the start, inside the day window, and no overlap with the other breaks
 * (`excludeId` is the break being edited). Returns the clean values or a message to show by the row.
 */
export function validateBreakDraft(
  draft: BreakDraft,
  others: readonly BreakWindow[],
  window: { windowStartHourIst: number; windowEndHourIst: number },
  options: { excludeId?: string; cycle?: HourCycle } = {},
): { ok: true; value: Omit<BreakWindow, 'id'> } | { ok: false; error: string } {
  const cycle = options.cycle ?? '12h';
  const label = draft.label.trim().replace(/\s+/g, ' ');
  if (!label) return { ok: false, error: 'Enter a break label.' };
  if (label.length > BREAK_LABEL_MAX) {
    return { ok: false, error: `Keep the break label to ${BREAK_LABEL_MAX} characters or fewer.` };
  }
  const startMinuteIst = parseHHMMToMinutes(draft.start);
  const endMinuteIst = parseHHMMToMinutes(draft.end);
  if (startMinuteIst === null || endMinuteIst === null) return { ok: false, error: 'Enter a start and end time.' };
  if (endMinuteIst <= startMinuteIst) return { ok: false, error: 'The break must end after it starts.' };
  const dayStart = window.windowStartHourIst * 60;
  const dayEnd = window.windowEndHourIst * 60;
  if (startMinuteIst < dayStart || endMinuteIst > dayEnd) {
    return {
      ok: false,
      error: `The break must fall within the day (${formatHourOfDay(window.windowStartHourIst, cycle)} – ${formatHourOfDay(window.windowEndHourIst, cycle)} IST).`,
    };
  }
  const clash = others.find(
    (b) => b.id !== options.excludeId && startMinuteIst < b.endMinuteIst && b.startMinuteIst < endMinuteIst,
  );
  if (clash) {
    return {
      ok: false,
      error: `Overlaps ${clash.label} (${formatIstMinutesRange(clash.startMinuteIst, clash.endMinuteIst, cycle)}).`,
    };
  }
  return { ok: true, value: { label, startMinuteIst, endMinuteIst } };
}

/**
 * Deterministic conversion of an IST calendar date + minutes-from-midnight to UTC ISO-8601.
 * Immune to host OS / browser timezone settings.
 */
export function istDateMinutesToUtcIso(dateIst: string, minutesFromMidnightIst: number): string {
  if (!DATE_IST_RE.test(dateIst)) {
    throw new Error(`Invalid dateIst format: ${dateIst}`);
  }
  const [y, m, d] = dateIst.split('-').map(Number);
  const utcMs = Date.UTC(y!, m! - 1, d!, 0, minutesFromMidnightIst - IST_OFFSET_MINUTES, 0, 0);
  return new Date(utcMs).toISOString();
}

export function isValidDateIst(dateIst: string): boolean {
  if (!DATE_IST_RE.test(dateIst)) return false;
  const [y, m, d] = dateIst.split('-').map(Number);
  const check = new Date(Date.UTC(y!, m! - 1, d!));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m! - 1 && check.getUTCDate() === d;
}

/**
 * Strictly validates whether YYYY-MM-DD falls on Saturday.
 */
export function isSaturdayIst(dateIst: string): boolean {
  if (!isValidDateIst(dateIst)) return false;
  const [y, m, d] = dateIst.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() === 6;
}

/**
 * Returns the next `count` Saturdays (YYYY-MM-DD in IST) starting from `fromDate`.
 */
export function getUpcomingSaturdaysIst(count = 4, fromDate: Date = new Date()): string[] {
  // Shift current UTC instant to IST wall clock date components
  const istNow = new Date(fromDate.getTime() + IST_OFFSET_MINUTES * 60 * 1000);
  const startUtcDay = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
  const dayOfWeek = new Date(startUtcDay).getUTCDay();
  const daysUntilSat = (6 - dayOfWeek + 7) % 7;

  const saturdays: string[] = [];
  for (let i = 0; i < count; i++) {
    const satDate = new Date(startUtcDay + (daysUntilSat + i * 7) * 86400 * 1000);
    const y = satDate.getUTCFullYear();
    const m = String(satDate.getUTCMonth() + 1).padStart(2, '0');
    const d = String(satDate.getUTCDate()).padStart(2, '0');
    saturdays.push(`${y}-${m}-${d}`);
  }
  return saturdays;
}

/**
 * Generates a Saturday schedule template with interview slots, mandatory buffers,
 * and explicit panel break windows (emitted as BLOCKED BREAK entries).
 */
export function generateSaturdayTemplateSlots(options: {
  dateIst: string;
  windowStartHourIst: number;
  windowEndHourIst: number;
  durationMin: 45 | 60;
  bufferMin: number;
  breaks: readonly BreakWindow[];
  capacity: number;
  bookingDeadlineHours: number;
}): GeneratedSlot[] {
  if (!isSaturdayIst(options.dateIst)) {
    throw new Error('Only Saturday dates are permitted for mentorship interviews.');
  }

  const startMin = options.windowStartHourIst * 60;
  const endMin = options.windowEndHourIst * 60;
  if (endMin <= startMin || options.capacity < 1 || options.bufferMin < 0) {
    throw new Error('Invalid scheduling window configuration.');
  }

  const validBreaks = options.breaks
    .filter((b) => b.endMinuteIst > b.startMinuteIst && b.endMinuteIst > startMin && b.startMinuteIst < endMin)
    .map((b) => ({
      ...b,
      startMinuteIst: Math.max(startMin, b.startMinuteIst),
      endMinuteIst: Math.min(endMin, b.endMinuteIst),
    }))
    .sort((a, b) => a.startMinuteIst - b.startMinuteIst);

  const slots: GeneratedSlot[] = [];
  const emittedBreakIds = new Set<string>();
  let cursor = startMin;
  let interviewIndex = 1;

  while (cursor < endMin) {
    // Emit any break that starts at or before the current cursor and hasn't ended yet.
    const activeBreak = validBreaks.find(
      (b) => !emittedBreakIds.has(b.id) && b.startMinuteIst <= cursor && b.endMinuteIst > cursor,
    );
    if (activeBreak) {
      emittedBreakIds.add(activeBreak.id);
      const breakStartUtc = istDateMinutesToUtcIso(options.dateIst, activeBreak.startMinuteIst);
      const breakEndUtc = istDateMinutesToUtcIso(options.dateIst, activeBreak.endMinuteIst);
      slots.push({
        dateIst: options.dateIst,
        startUtc: breakStartUtc,
        endUtc: breakEndUtc,
        durationMin: options.durationMin,
        bufferMin: 0,
        capacity: 0,
        slotType: 'BREAK',
        label: activeBreak.label,
        status: 'BLOCKED',
        bookingDeadlineUtc: breakStartUtc,
      });
      cursor = activeBreak.endMinuteIst;
      continue;
    }

    const slotEnd = cursor + options.durationMin;
    if (slotEnd > endMin) break;

    // If a break overlaps this candidate interview window, jump straight to that break.
    const overlappingBreak = validBreaks.find(
      (b) => !emittedBreakIds.has(b.id) && b.startMinuteIst < slotEnd && b.endMinuteIst > cursor,
    );
    if (overlappingBreak) {
      cursor = overlappingBreak.startMinuteIst;
      continue;
    }

    const startUtc = istDateMinutesToUtcIso(options.dateIst, cursor);
    const endUtc = istDateMinutesToUtcIso(options.dateIst, slotEnd);
    const deadlineMs = new Date(startUtc).getTime() - options.bookingDeadlineHours * 3600 * 1000;

    slots.push({
      dateIst: options.dateIst,
      startUtc,
      endUtc,
      durationMin: options.durationMin,
      bufferMin: options.bufferMin,
      capacity: options.capacity,
      slotType: 'INTERVIEW',
      label: `Slot ${interviewIndex}`,
      status: 'OPEN',
      bookingDeadlineUtc: new Date(deadlineMs).toISOString(),
    });
    interviewIndex += 1;
    cursor = slotEnd + options.bufferMin;
  }

  return slots;
}
