export const CANONICAL_TIMEZONE = 'Asia/Kolkata';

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
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).format(date);
}

export function formatDualTime(isoUtc: string, userTimezone?: string): {
  ist: string;
  local: string;
  sameAsIst: boolean;
} {
  const tz = userTimezone || detectUserTimezone();
  const ist = formatTimeInZone(isoUtc, CANONICAL_TIMEZONE);
  const local = formatTimeInZone(isoUtc, tz);
  return {
    ist,
    local,
    sameAsIst: tz === CANONICAL_TIMEZONE,
  };
}
