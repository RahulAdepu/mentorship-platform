import { describe, expect, it } from 'vitest';
import { formatDualTime, formatTimeInZone, isIndiaTimeZone } from '@/lib/timezone';
import { applyDarkMode, readStoredDarkMode } from '@/lib/theme';

const NINE_AM_IST = '2027-01-02T03:30:00.000Z';

describe('timezone labels', () => {
  it('labels India times IST rather than GMT+5:30', () => {
    expect(formatTimeInZone(NINE_AM_IST, 'Asia/Kolkata')).toBe('Sat, Jan 2, 9:00 AM IST');
    expect(formatTimeInZone(NINE_AM_IST, 'Asia/Calcutta')).toBe('Sat, Jan 2, 9:00 AM IST');
  });

  it('treats the Asia/Calcutta alias as IST, other zones as local', () => {
    expect(isIndiaTimeZone('Asia/Calcutta')).toBe(true);
    expect(isIndiaTimeZone('America/New_York')).toBe(false);
    expect(formatDualTime(NINE_AM_IST, 'Asia/Calcutta').sameAsIst).toBe(true);
    const ny = formatDualTime(NINE_AM_IST, 'America/New_York');
    expect(ny.sameAsIst).toBe(false);
    expect(ny.local).toMatch(/^Fri, Jan 1, 10:30\sPM (EST|GMT-5)$/);
  });
});

describe('dark mode preference', () => {
  it('defaults to dark when nothing is stored', () => {
    localStorage.clear();
    expect(readStoredDarkMode()).toBe(true);
  });

  it('is applied to the page and remembered', () => {
    applyDarkMode(true);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(readStoredDarkMode()).toBe(true);
    applyDarkMode(false);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(readStoredDarkMode()).toBe(false);
  });
});
