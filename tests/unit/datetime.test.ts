import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dayDifferenceHint,
  dayKey,
  formatClock,
  formatDate,
  formatDateTime,
  formatIstMinutesRange,
  formatSlot,
  formatTimeRange,
  friendlyZoneName,
  groupByDay,
  isIndiaTimeZone,
  isSameTimeZone,
  safeTimeZone,
  shouldAutoUpdateTimezone,
  zoneAbbr,
} from '@/lib/datetime';

const TORONTO = 'America/Toronto';
const INDIA = 'Asia/Kolkata';
const LONDON = 'Europe/London';
const TOKYO = 'Asia/Tokyo';
const LA = 'America/Los_Angeles';

/** [start UTC, end UTC, zone, expected] */
type Row = [string, string, string, string];

// Saturday 2 Jan 2027 in India. 9 AM IST = 03:30Z.
const NINE_IST: [string, string] = ['2027-01-02T03:30:00Z', '2027-01-02T04:30:00Z'];
const ELEVEN_IST: [string, string] = ['2027-01-02T05:30:00Z', '2027-01-02T06:30:00Z'];

describe('formatTimeRange', () => {
  it.each<Row>([
    // One slot, five zones
    [...NINE_IST, INDIA, '9–10 AM'],
    [...NINE_IST, TORONTO, '10:30–11:30 PM'],
    [...NINE_IST, LONDON, '3:30–4:30 AM'],
    [...NINE_IST, TOKYO, '12:30–1:30 PM'],
    [...NINE_IST, LA, '7:30–8:30 PM'],
    // AM/PM differ across noon; same period is written once
    [...ELEVEN_IST, INDIA, '11 AM–12 PM'],
    [...ELEVEN_IST, TORONTO, '12:30–1:30 AM'],
    [...ELEVEN_IST, TOKYO, '2:30–3:30 PM'],
    ['2027-01-02T06:00:00Z', '2027-01-02T07:00:00Z', INDIA, '11:30 AM–12:30 PM'],
    ['2027-01-02T09:30:00Z', '2027-01-02T10:30:00Z', INDIA, '3–4 PM'],
    // 45-minute slots
    ['2027-01-02T04:00:00Z', '2027-01-02T04:45:00Z', INDIA, '9:30–10:15 AM'],
    ['2027-01-02T04:00:00Z', '2027-01-02T04:45:00Z', TORONTO, '11–11:45 PM'],
    // Crossing midnight in the display zone
    ['2027-01-02T04:30:00Z', '2027-01-02T05:30:00Z', TORONTO, '11:30 PM–12:30 AM (+1)'],
    ['2027-01-02T04:00:00Z', '2027-01-02T05:00:00Z', TORONTO, '11 PM–12 AM (+1)'],
    ['2027-01-02T07:30:00Z', '2027-01-02T08:30:00Z', LA, '11:30 PM–12:30 AM (+1)'],
    // DST change weekend in Toronto (clocks go back Sun 1 Nov 2026; forward Sun 8 Mar 2026)
    ['2026-10-31T03:30:00Z', '2026-10-31T04:30:00Z', TORONTO, '11:30 PM–12:30 AM (+1)'], // still EDT
    ['2026-11-07T03:30:00Z', '2026-11-07T04:30:00Z', TORONTO, '10:30–11:30 PM'], // EST
    ['2026-03-07T03:30:00Z', '2026-03-07T04:30:00Z', TORONTO, '10:30–11:30 PM'], // EST
    ['2026-03-14T03:30:00Z', '2026-03-14T04:30:00Z', TORONTO, '11:30 PM–12:30 AM (+1)'], // EDT
    ['2026-10-31T03:30:00Z', '2026-10-31T04:30:00Z', LONDON, '3:30–4:30 AM'], // UK already on GMT
    ['2026-10-31T03:30:00Z', '2026-10-31T04:30:00Z', LA, '8:30–9:30 PM'], // PDT
  ])('%s → %s in %s = %s', (start, end, zone, expected) => {
    expect(formatTimeRange(start, end, zone)).toBe(expected);
  });

  it('shows just the start for a missing or non-positive end, and survives bad input', () => {
    expect(formatTimeRange(NINE_IST[0], null, INDIA)).toBe('9 AM');
    expect(formatTimeRange(NINE_IST[0], NINE_IST[0], INDIA)).toBe('9 AM');
    expect(formatTimeRange(NINE_IST[1], NINE_IST[0], INDIA)).toBe('10 AM');
    expect(formatTimeRange('not a date', NINE_IST[1], INDIA)).toBe('Invalid time');
    expect(formatTimeRange(...NINE_IST, 'Not/AZone')).toBe('9–10 AM'); // unknown zone → IST
  });

  it('never contains ICU spacing quirks or GMT+5:30', () => {
    const text = formatSlot(...NINE_IST, 'Asia/Calcutta');
    expect(text).toBe('Sat, Jan 2 · 9–10 AM');
    expect(text).not.toMatch(/[\u202f\u00a0]|GMT/);
  });
});

describe('days, moments and zones', () => {
  it('formats a slot with its day in the display zone', () => {
    expect(formatSlot(...NINE_IST, INDIA)).toBe('Sat, Jan 2 · 9–10 AM');
    expect(formatSlot(...NINE_IST, TORONTO)).toBe('Fri, Jan 1 · 10:30–11:30 PM');
    expect(formatSlot(...NINE_IST, TOKYO)).toBe('Sat, Jan 2 · 12:30–1:30 PM');
  });

  it('formats moments and dates', () => {
    expect(formatClock(NINE_IST[0], INDIA)).toBe('9 AM');
    expect(formatDateTime('2027-01-02T04:00:00Z', INDIA)).toBe('Sat, Jan 2, 9:30 AM');
    expect(formatDateTime('2027-01-02T04:00:00Z', TORONTO)).toBe('Fri, Jan 1, 11 PM');
    expect(formatDate('2027-01-02T04:00:00Z', TORONTO)).toBe('Jan 1, 2027');
    expect(dayKey(NINE_IST[0], TORONTO)).toBe('2027-01-01');
    expect(dayKey(NINE_IST[0], INDIA)).toBe('2027-01-02');
  });

  it('hints when the day differs from the day in India', () => {
    expect(dayDifferenceHint(NINE_IST[0], TORONTO)).toBe('Fri in Toronto · Sat in India');
    expect(dayDifferenceHint(NINE_IST[0], LA)).toBe('Fri in Los Angeles · Sat in India');
    expect(dayDifferenceHint(NINE_IST[0], TOKYO)).toBeNull();
    expect(dayDifferenceHint(NINE_IST[0], INDIA)).toBeNull();
    expect(dayDifferenceHint(ELEVEN_IST[0], TORONTO)).toBeNull(); // Sat 12:30 AM in Toronto
  });

  it('names zones the way people say them', () => {
    expect(friendlyZoneName(TORONTO)).toBe('Eastern Time (Toronto)');
    expect(friendlyZoneName(LA)).toBe('Pacific Time (Los Angeles)');
    expect(friendlyZoneName(INDIA)).toBe('IST (India)');
    expect(friendlyZoneName('Asia/Calcutta')).toBe('IST (India)');
    expect(friendlyZoneName('UTC')).toBe('UTC');
    expect(zoneAbbr(TORONTO, '2027-01-02T00:00:00Z')).toBe('EST');
    expect(zoneAbbr(TORONTO, '2027-07-03T00:00:00Z')).toBe('EDT');
    expect(zoneAbbr(INDIA)).toBe('IST');
  });

  it('validates and compares zones, aliases included', () => {
    expect(safeTimeZone('Mars/Olympus')).toBe(INDIA);
    expect(safeTimeZone(undefined)).toBe(INDIA);
    expect(safeTimeZone(TORONTO)).toBe(TORONTO);
    expect(isIndiaTimeZone('Asia/Calcutta')).toBe(true);
    expect(isIndiaTimeZone(TORONTO)).toBe(false);
    expect(isSameTimeZone('Asia/Calcutta', INDIA)).toBe(true);
    expect(isSameTimeZone(TORONTO, 'America/New_York')).toBe(false);
  });

  it('formats India template minutes as an IST range', () => {
    expect(formatIstMinutesRange(11 * 60, 11 * 60 + 15)).toBe('11–11:15 AM IST');
    expect(formatIstMinutesRange(13 * 60, 14 * 60)).toBe('1–2 PM IST');
  });
});

describe('groupByDay', () => {
  const slots = ['2027-01-02T03:30:00Z', '2027-01-02T04:30:00Z', '2027-01-02T05:30:00Z', '2027-01-02T14:00:00Z'];

  it('splits one India Saturday into Friday evening and Saturday in Toronto', () => {
    const groups = groupByDay(slots, (s) => s, TORONTO);
    expect(groups.map((g) => [g.key, g.label, g.items.length])).toEqual([
      ['2027-01-01', 'Fri, Jan 1', 2],
      ['2027-01-02', 'Sat, Jan 2', 2],
    ]);
  });

  it('keeps it one day in India', () => {
    expect(groupByDay(slots, (s) => s, INDIA).map((g) => g.label)).toEqual(['Sat, Jan 2']);
  });
});

describe('formatter cache', () => {
  afterEach(() => vi.restoreAllMocks());

  it('builds no new Intl formatters once a zone has been used', () => {
    formatSlot(...NINE_IST, TORONTO);
    formatDateTime(NINE_IST[0], TORONTO);
    dayDifferenceHint(NINE_IST[0], TORONTO);
    const spy = vi.spyOn(Intl, 'DateTimeFormat');
    for (let i = 0; i < 200; i++) {
      formatSlot(...NINE_IST, TORONTO);
      formatDateTime(NINE_IST[0], TORONTO);
      dayDifferenceHint(NINE_IST[0], TORONTO);
    }
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('shouldAutoUpdateTimezone', () => {
  it.each([
    ['default', INDIA, TORONTO, true],
    ['auto', TORONTO, LONDON, true],
    [undefined, INDIA, TORONTO, true], // older response without the field
    ['manual', INDIA, TORONTO, false],
    ['manual', LONDON, TORONTO, false],
    ['default', INDIA, INDIA, false],
    ['default', INDIA, 'Asia/Calcutta', false], // alias of the same zone
    ['auto', TORONTO, TORONTO, false],
    ['default', INDIA, 'Mars/Olympus', false],
    ['default', INDIA, '', false],
  ])('source %s, stored %s, browser %s → %s', (source, stored, detected, expected) => {
    expect(shouldAutoUpdateTimezone(source, stored, detected)).toBe(expected);
  });
});
