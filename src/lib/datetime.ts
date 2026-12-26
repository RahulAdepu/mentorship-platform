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

/** "11–11:15 AM IST": a window given as minutes after midnight in India (template breaks). */
export function formatIstMinutesRange(startMinute: number, endMinute: number): string {
  const midnightIst = Date.UTC(2000, 0, 1) - 330 * 60_000;
  return `${formatTimeRange(midnightIst + startMinute * 60_000, midnightIst + endMinute * 60_000, IST_ZONE)} IST`;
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
