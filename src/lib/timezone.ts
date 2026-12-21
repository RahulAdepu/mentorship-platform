export const CANONICAL_TIMEZONE = 'Asia/Kolkata';

/** True when the runtime's Intl accepts `timeZone` (an IANA zone or an alias it knows). */
export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * A stored profile timezone can be anything older data or another client saved; Intl throws a
 * RangeError on an unknown zone, which would crash every page that renders a slot time.
 */
export function safeTimeZone(timeZone: string | undefined | null): string {
  return timeZone && isValidTimeZone(timeZone) ? timeZone : CANONICAL_TIMEZONE;
}

export function detectUserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && typeof tz === 'string' ? tz : CANONICAL_TIMEZONE;
  } catch {
    return CANONICAL_TIMEZONE;
  }
}

export function formatTimeInZone(isoUtc: string, timeZone: string): string {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) {
    return 'Invalid time';
  }
  return new Intl.DateTimeFormat('en-US', {
    timeZone: safeTimeZone(timeZone),
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).format(date);
}

export function formatDualTime(
  isoUtc: string,
  userTimezone?: string,
): {
  ist: string;
  local: string;
  sameAsIst: boolean;
} {
  const tz = safeTimeZone(userTimezone || detectUserTimezone());
  const ist = formatTimeInZone(isoUtc, CANONICAL_TIMEZONE);
  const local = formatTimeInZone(isoUtc, tz);
  return {
    ist,
    local,
    sameAsIst: tz === CANONICAL_TIMEZONE,
  };
}
