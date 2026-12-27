import { describe, expect, it } from 'vitest';
import { formatDateTime, formatSlot, isIndiaTimeZone } from '@/lib/datetime';
import { applyDarkMode, readStoredDarkMode } from '@/lib/theme';

const NINE_AM_IST = '2027-01-02T03:30:00.000Z';
const TEN_AM_IST = '2027-01-02T04:30:00.000Z';

describe('timezone labels', () => {
  it('formats India times from parts (no GMT+5:30, no narrow spaces)', () => {
    expect(formatDateTime(NINE_AM_IST, 'Asia/Kolkata')).toBe('Sat, Jan 2, 9 AM');
    expect(formatSlot(NINE_AM_IST, TEN_AM_IST, 'Asia/Calcutta')).toBe('Sat, Jan 2 · 9–10 AM');
  });

  it('treats the Asia/Calcutta alias as IST, other zones as local', () => {
    expect(isIndiaTimeZone('Asia/Calcutta')).toBe(true);
    expect(isIndiaTimeZone('America/New_York')).toBe(false);
    expect(formatSlot(NINE_AM_IST, TEN_AM_IST, 'America/New_York')).toBe('Fri, Jan 1 · 10:30–11:30 PM');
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

  it('keeps the browser bar colour in step with the theme', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
    applyDarkMode(true);
    expect(meta.content).toBe('#181715');
    applyDarkMode(false);
    expect(meta.content).toBe('#ffffff');
    meta.remove();
  });
});
