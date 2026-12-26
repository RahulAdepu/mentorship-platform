/**
 * Date and time formatting shared by the web app and the API (booking emails). Intl only, no date
 * library. Wording is en-US with a 12-hour clock everywhere (the product copy is English, and mixing
 * localized month names into English sentences reads badly); only the time zone varies.
 *
 *   formatTimeRange  "9–10 AM", "11 AM–12 PM", "9:30–10:15 AM", "11 PM–12 AM (+1)"
 *   formatSlot       "Sat, Jan 2 · 9–10 AM"
 *   formatDateTime   "Sat, Jan 2, 9:30 AM"
 *   friendlyZoneName "Eastern Time (Toronto)", "IST (India)"
 *
 * Intl.DateTimeFormat instances are expensive to build, so each (preset, zone) pair is built once and
 * cached for the life of the page / Worker isolate. Clock text is assembled from formatToParts, so ICU
 * differences (narrow no-break space before AM/PM, "GMT+5:30" for India) never leak into the output.
 */

export const IST_ZONE = 'Asia/Kolkata';

type DateInput = string | number | Date;

const PRESETS = {
  clock: { hour: 'numeric', minute: '2-digit', hour12: true },
  ymd: { year: 'numeric', month: '2-digit', day: '2-digit' },
  weekday: { weekday: 'short' },
  dayShort: { weekday: 'short', month: 'short', day: 'numeric' },
  dayLong: { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' },
  date: { month: 'short', day: 'numeric', year: 'numeric' },
  zoneShort: { timeZoneName: 'short' },
  zoneGeneric: { timeZoneName: 'longGeneric' },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

type Preset = keyof typeof PRESETS;

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Cached formatter for a preset in a zone. Throws a RangeError for an unknown zone (use safeTimeZone). */
function fmt(preset: Preset, timeZone: string): Intl.DateTimeFormat {
  const key = `${preset}|${timeZone}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { ...PRESETS[preset], timeZone });
    formatters.set(key, f);
  }
  return f;
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  for (const p of parts) if (p.type === type) return p.value;
  return '';
}

function toDate(value: DateInput): Date | null {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const INVALID = 'Invalid time';

// ── Zones ────────────────────────────────────────────────────────────────────

const zoneValidity = new Map<string, boolean>();

/** True when the runtime's Intl accepts `timeZone` (an IANA zone or an alias it knows). */
export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || !timeZone || timeZone.length > 64) return false;
  let valid = zoneValidity.get(timeZone);
  if (valid === undefined) {
    try {
      fmt('ymd', timeZone);
      valid = true;
    } catch {
      valid = false;
    }
    zoneValidity.set(timeZone, valid);
  }
  return valid;
}

/** A stored zone can be anything older data saved; Intl throws on an unknown one, so fall back. */
export function safeTimeZone(timeZone: string | null | undefined, fallback = IST_ZONE): string {
  return isValidTimeZone(timeZone) ? timeZone : fallback;
}

const canonicalZones = new Map<string, string>();
function canonicalZone(timeZone: string): string {
  let c = canonicalZones.get(timeZone);
  if (c === undefined) {
    c = isValidTimeZone(timeZone) ? fmt('ymd', timeZone).resolvedOptions().timeZone : timeZone;
    canonicalZones.set(timeZone, c);
  }
  return c;
}

/** Asia/Kolkata, or an alias of it such as Asia/Calcutta (what some Chromium builds report for India). */
export function isIndiaTimeZone(timeZone: string | null | undefined): boolean {
  if (!timeZone) return false;
  return timeZone === IST_ZONE || canonicalZone(timeZone) === canonicalZone(IST_ZONE);
}

/** Same zone, aliases included ("Asia/Calcutta" equals "Asia/Kolkata"). */
export function isSameTimeZone(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a === b || canonicalZone(a) === canonicalZone(b);
}

/**
 * Should the browser's zone replace the stored profile zone? Only when the stored one was never chosen
 * by the person ('default') or was itself detected ('auto', e.g. they moved), and it actually differs.
 * A 'manual' choice made in My Profile is never overwritten. The API applies the same rule.
 */
export function shouldAutoUpdateTimezone(
  source: string | null | undefined,
  storedZone: string | null | undefined,
  detectedZone: string | null | undefined,
): boolean {
  if (source === 'manual' || !isValidTimeZone(detectedZone)) return false;
  return !isSameTimeZone(storedZone, detectedZone);
}

/** "Toronto", "Los Angeles", "India" for India zones, the id itself for "UTC" and friends. */
export function zoneCity(timeZone: string): string {
  if (isIndiaTimeZone(timeZone)) return 'India';
  const slash = timeZone.lastIndexOf('/');
  return (slash >= 0 ? timeZone.slice(slash + 1) : timeZone).replace(/_/g, ' ');
}

/** "EST", "EDT", "GMT+1", "GMT+9"; India is always "IST". */
export function zoneAbbr(timeZone: string, at: DateInput = Date.now()): string {
  const zone = safeTimeZone(timeZone);
  if (isIndiaTimeZone(zone)) return 'IST';
  const d = toDate(at) ?? new Date();
  return part(fmt('zoneShort', zone).formatToParts(d), 'timeZoneName') || zone;
}

/** "Eastern Time (Toronto)", "Japan Standard Time (Tokyo)", "IST (India)", "UTC". Use: "Times in …". */
export function friendlyZoneName(timeZone: string, at: DateInput = Date.now()): string {
  const zone = safeTimeZone(timeZone);
  if (isIndiaTimeZone(zone)) return 'IST (India)';
  if (!zone.includes('/')) return zone; // "UTC"
  const city = zoneCity(zone);
  let name = '';
  try {
    name = part(fmt('zoneGeneric', zone).formatToParts(toDate(at) ?? new Date()), 'timeZoneName');
  } catch {
    // longGeneric is newer than the rest of Intl; fall back to the short name.
  }
  if (!name || /^GMT[+-]/.test(name)) name = zoneAbbr(zone, at);
  return name === city ? name : `${name} (${city})`;
}

// ── Pieces ───────────────────────────────────────────────────────────────────

interface Clock {
  /** "9" or "9:30" */
  text: string;
  /** "AM" | "PM" */
  period: string;
}

function clock(d: Date, zone: string): Clock {
  const parts = fmt('clock', zone).formatToParts(d);
  const minute = part(parts, 'minute');
  const hour = part(parts, 'hour');
  return {
    text: minute === '00' ? hour : `${hour}:${minute}`,
    period: part(parts, 'dayPeriod').toUpperCase(),
  };
}

/** "2027-01-02": the calendar day in the zone (a sortable grouping key). */
export function dayKey(value: DateInput, timeZone: string): string {
  const d = toDate(value);
  if (!d) return '';
  const parts = fmt('ymd', safeTimeZone(timeZone)).formatToParts(d);
  return `${part(parts, 'year')}-${part(parts, 'month')}-${part(parts, 'day')}`;
}

/** "9 AM", "9:30 PM" */
export function formatClock(value: DateInput, timeZone: string): string {
  const d = toDate(value);
  if (!d) return INVALID;
  const c = clock(d, safeTimeZone(timeZone));
  return `${c.text} ${c.period}`;
}

/** "Sat, Jan 2" (short) or "Saturday, January 2, 2027" (long). */
export function formatDay(value: DateInput, timeZone: string, style: 'short' | 'long' = 'short'): string {
  const d = toDate(value);
  if (!d) return INVALID;
  return fmt(style === 'long' ? 'dayLong' : 'dayShort', safeTimeZone(timeZone)).format(d);
}

/** "Sat" */
export function formatWeekday(value: DateInput, timeZone: string): string {
  const d = toDate(value);
  return d ? fmt('weekday', safeTimeZone(timeZone)).format(d) : INVALID;
}

/** "Jan 2, 2027" */
export function formatDate(value: DateInput, timeZone: string): string {
  const d = toDate(value);
  return d ? fmt('date', safeTimeZone(timeZone)).format(d) : INVALID;
}

/** "Sat, Jan 2, 9:30 AM": a moment (sign-in, audit entry, offer expiry). */
export function formatDateTime(value: DateInput, timeZone: string): string {
  const d = toDate(value);
  if (!d) return INVALID;
  const zone = safeTimeZone(timeZone);
  const c = clock(d, zone);
  return `${fmt('dayShort', zone).format(d)}, ${c.text} ${c.period}`;
}

// ── Ranges ───────────────────────────────────────────────────────────────────

/**
 * "9–10 AM", "11 AM–12 PM", "3–4 PM", "11:30 AM–12:30 PM", "9:30–10:15 AM". ":00" is dropped, AM/PM is
 * written once when both ends share it, and an end on the next calendar day (in the zone) gets "(+1)":
 * "11 PM–12 AM (+1)". An end that is missing or not after the start gives just the start time.
 */
export function formatTimeRange(start: DateInput, end: DateInput | null | undefined, timeZone: string): string {
  const s = toDate(start);
  if (!s) return INVALID;
  const zone = safeTimeZone(timeZone);
  const a = clock(s, zone);
  const e = end == null ? null : toDate(end);
  if (!e || e.getTime() <= s.getTime()) return `${a.text} ${a.period}`;
  const b = clock(e, zone);
  const nextDay = dayKey(e, zone) !== dayKey(s, zone) ? ' (+1)' : '';
  const range =
    a.period === b.period && !nextDay
      ? `${a.text}–${b.text} ${b.period}`
      : `${a.text} ${a.period}–${b.text} ${b.period}`;
  return range + nextDay;
}

/** "Sat, Jan 2 · 9–10 AM" */
export function formatSlot(start: DateInput, end: DateInput | null | undefined, timeZone: string): string {
  const s = toDate(start);
  if (!s) return INVALID;
  return `${formatDay(s, timeZone)} · ${formatTimeRange(s, end, timeZone)}`;
}

/**
 * "Fri in Toronto · Sat in India" when the weekday in `timeZone` differs from the weekday in India
 * (interviews are Saturdays in India), else null. Use it where the day matters (booking, confirmation).
 */
export function dayDifferenceHint(value: DateInput, timeZone: string): string | null {
  const d = toDate(value);
  if (!d) return null;
  const zone = safeTimeZone(timeZone);
  if (isIndiaTimeZone(zone)) return null;
  const here = formatWeekday(d, zone);
  const india = formatWeekday(d, IST_ZONE);
  return here === india ? null : `${here} in ${zoneCity(zone)} · ${india} in India`;
}
