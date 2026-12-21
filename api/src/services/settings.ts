import type { PlatformSettings } from '../../../shared/types';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';

const DEFAULTS: PlatformSettings = {
  bookingsOpen: true,
  registrationMode: 'INVITE_ONLY',
  defaultDurationMin: 60,
  bufferMinutes: 15,
  windowStartHourIst: 9,
  windowEndHourIst: 20,
  cancelCutoffHours: 12,
  bookingDeadlineHours: 24,
  maxActiveBookingsPerCandidate: 1,
  defaultCapacityPerSlot: 2,
  defaultBreaks: [
    { id: 'brk_morning', label: 'Morning Tea Break', startMinuteIst: 660, endMinuteIst: 675 },
    { id: 'brk_lunch', label: 'Lunch Break', startMinuteIst: 780, endMinuteIst: 840 },
    { id: 'brk_evening', label: 'Evening Break', startMinuteIst: 1020, endMinuteIst: 1035 },
  ],
  defaultRubric: [
    { id: 'problem_solving', label: 'Problem Solving & Approach', maxScore: 5 },
    { id: 'fundamentals', label: 'Core Fundamentals', maxScore: 5 },
    { id: 'communication', label: 'Communication & Clarity', maxScore: 5 },
    { id: 'ownership', label: 'Mindset & Ownership', maxScore: 5 },
  ],
};

function tryParse(val: string): unknown {
  try {
    return JSON.parse(val);
  } catch {
    return val;
  }
}

export async function loadSettings(db: DrizzleDb): Promise<PlatformSettings> {
  const rows = await db.select().from(schema.systemSettings).all();
  const stored: Record<string, unknown> = {};
  for (const r of rows) {
    stored[r.key] = tryParse(r.value);
  }
  return { ...DEFAULTS, ...stored } as PlatformSettings;
}

export function getDefaults(): PlatformSettings {
  return { ...DEFAULTS };
}
