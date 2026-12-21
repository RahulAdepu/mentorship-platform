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

/** Asia/Kolkata, or an alias of it such as Asia/Calcutta (what Chromium reports for India). */
export function isIndiaTimeZone(timeZone: string): boolean {
  if (timeZone === CANONICAL_TIMEZONE) return true;
  try {
    const resolve = (tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
    return resolve(timeZone) === resolve(CANONICAL_TIMEZONE);
  } catch {
    return false;
  }
}

export function formatTimeInZone(isoUtc: string, timeZone: string): string {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) {
    return 'Invalid time';
  }
  const zone = safeTimeZone(timeZone);
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).format(date);
  // Browsers label India "GMT+5:30"; the product and its users say IST.
  return isIndiaTimeZone(zone) ? text.replace(/GMT\+5:30$/, 'IST') : text;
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
    sameAsIst: isIndiaTimeZone(tz),
  };
}
