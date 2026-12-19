import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PANEL_BREAKS,
  generateSaturdayTemplateSlots,
  getUpcomingSaturdaysIst,
  isSaturdayIst,
  istDateMinutesToUtcIso,
} from '@/lib/scheduling';

describe('Phase 4 — Saturday Scheduling & Break Template Engine', () => {
  it('accepts only Saturday dates in IST', () => {
    expect(isSaturdayIst('2026-12-26')).toBe(true); // Saturday
    expect(isSaturdayIst('2026-12-25')).toBe(false); // Friday
    expect(isSaturdayIst('2026-12-27')).toBe(false); // Sunday
    expect(isSaturdayIst('2026-02-30')).toBe(false); // Invalid calendar date
  });

  it('returns strictly Saturday dates from getUpcomingSaturdaysIst', () => {
    const sats = getUpcomingSaturdaysIst(5, new Date('2026-12-19T10:00:00.000Z'));
    expect(sats).toHaveLength(5);
    for (const d of sats) {
      expect(isSaturdayIst(d)).toBe(true);
    }
  });

  it('converts IST wall clock deterministically to UTC', () => {
    // 09:00 IST == 03:30 UTC
    expect(istDateMinutesToUtcIso('2026-12-26', 9 * 60)).toBe('2026-12-26T03:30:00.000Z');
    // 20:00 IST == 14:30 UTC
    expect(istDateMinutesToUtcIso('2026-12-26', 20 * 60)).toBe('2026-12-26T14:30:00.000Z');
  });

  it('generates default Saturday 9 AM–8 PM IST template with Morning Tea, Lunch, and Evening breaks and zero overlaps', () => {
    const slots = generateSaturdayTemplateSlots({
      dateIst: '2026-12-26',
      windowStartHourIst: 9,
      windowEndHourIst: 20,
      durationMin: 60,
      bufferMin: 15,
      breaks: DEFAULT_PANEL_BREAKS,
      capacity: 2,
      bookingDeadlineHours: 24,
    });

    const interviews = slots.filter((s) => s.slotType === 'INTERVIEW');
    const breaks = slots.filter((s) => s.slotType === 'BREAK');

    expect(interviews.length).toBeGreaterThanOrEqual(5);
    expect(breaks.map((b) => b.label)).toEqual([
      'Morning Tea Break',
      'Lunch Break',
      'Evening Break',
    ]);
    expect(breaks.every((b) => b.status === 'BLOCKED' && b.capacity === 0)).toBe(true);

    // Ensure strictly non-overlapping chronological order
    for (let i = 1; i < slots.length; i++) {
      const prevEnd = new Date(slots[i - 1]!.endUtc).getTime();
      const currStart = new Date(slots[i]!.startUtc).getTime();
      expect(currStart).toBeGreaterThanOrEqual(prevEnd);
    }
  });

  it('rejects non-Saturday slot generation', () => {
    expect(() =>
      generateSaturdayTemplateSlots({
        dateIst: '2026-12-25',
        windowStartHourIst: 9,
        windowEndHourIst: 20,
        durationMin: 45,
        bufferMin: 15,
        breaks: DEFAULT_PANEL_BREAKS,
        capacity: 1,
        bookingDeadlineHours: 24,
      }),
    ).toThrow(/Saturday/i);
  });
});
