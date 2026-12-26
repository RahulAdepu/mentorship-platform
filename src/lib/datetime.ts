/**
 * The web app's single entry point for dates and times. Formatting lives in shared/datetime.ts (the
 * API's booking emails use the same functions); this adds browser-only helpers. Pick the zone with
 * useDisplayZone() (local time, or IST when the viewer switches it on) and pass it in.
 */
import { IST_ZONE, dayKey, formatDay, formatTimeRange } from '../../shared/datetime';

export {
  IST_ZONE,
  dayDifferenceHint,
  dayKey,
  formatClock,
  formatDate,
  formatDateTime,
  formatDay,
  formatSlot,
  formatTimeRange,
  friendlyZoneName,
  isIndiaTimeZone,
  isSameTimeZone,
  isValidTimeZone,
  safeTimeZone,
  shouldAutoUpdateTimezone,
  zoneAbbr,
} from '../../shared/datetime';

/** The browser's IANA zone (e.g. "America/Toronto"); IST when the runtime cannot tell. */
export function detectBrowserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' && tz ? tz : IST_ZONE;
  } catch {
    return IST_ZONE;
  }
}

/** How clock times in the schedule template are written: "9 AM" or "09:00". */
export type HourCycle = '12h' | '24h';

const pad2 = (n: number) => String(n).padStart(2, '0');

/** "13:05" from minutes after midnight; 1440 is "24:00" (the end of the day). */
export function formatMinutes24(minute: number): string {
  return `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`;
}

/**
 * "11–11:15 AM IST" (12h) or "11:00–11:15 IST" (24h): a window given as minutes after midnight in
 * India (template breaks).
 */
export function formatIstMinutesRange(startMinute: number, endMinute: number, cycle: HourCycle = '12h'): string {
  if (cycle === '24h') return `${formatMinutes24(startMinute)}–${formatMinutes24(endMinute)} IST`;
  const midnightIst = Date.UTC(2000, 0, 1) - 330 * 60_000;
  return `${formatTimeRange(midnightIst + startMinute * 60_000, midnightIst + endMinute * 60_000, IST_ZONE)} IST`;
}

/**
 * A whole hour of the day (0–24) for pickers: "9 AM", "12 PM", "12 AM (midnight)" for 0 and 24 in
 * 12h; "09:00" … "24:00" in 24h.
 */
export function formatHourOfDay(hour: number, cycle: HourCycle): string {
  if (cycle === '24h') return formatMinutes24(hour * 60);
  const h = hour % 24;
  if (h === 0) return '12 AM (midnight)';
  if (h === 12) return '12 PM';
  return h < 12 ? `${h} AM` : `${h - 12} PM`;
}

export interface DayGroup<T> {
  /** "2027-01-02" in the display zone. */
  key: string;
  /** "Sat, Jan 2" */
  label: string;
  items: T[];
}

/**
 * Items grouped by calendar day in `timeZone`, in first-seen order (pass them sorted by time).
 * Slots for one Saturday in India can fall on two days elsewhere (Fri evening and Sat morning in
 * Toronto), which is why lists group by the displayed day rather than by dateIst.
 */
export function groupByDay<T>(items: readonly T[], startOf: (item: T) => string, timeZone: string): DayGroup<T>[] {
  const groups = new Map<string, DayGroup<T>>();
  for (const item of items) {
    const start = startOf(item);
    const key = dayKey(start, timeZone);
    let group = groups.get(key);
    if (!group) {
      group = { key, label: formatDay(start, timeZone), items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  return [...groups.values()];
}
