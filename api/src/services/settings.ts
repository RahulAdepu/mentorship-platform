import type { PlatformSettings } from '../../../shared/types';
import type { DrizzleDb } from '../db/drizzle';
import { rawBinding } from '../lib/db-stats';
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
  defaultCapacityPerSlot: 1,
  reminderLeadMinutes: 120,
  foundersCanInterview: false,
  autoAssignInterviewers: true,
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

/** The settings query, for callers that put it in a D1 batch with other reads. */
export function settingsQuery(db: DrizzleDb) {
  return db.select().from(schema.systemSettings);
}

export function parseSettings(rows: Array<{ key: string; value: string }>): PlatformSettings {
  const stored: Record<string, unknown> = {};
  for (const r of rows) {
    // Only platform settings; internal bookkeeping rows (e.g. retentionLastRunAt) are not settings.
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, r.key)) continue;
    stored[r.key] = tryParse(r.value);
  }
  return { ...DEFAULTS, ...stored } as PlatformSettings;
}

/** Always reads D1. Every write path uses this, so a decision is never made on stale settings. */
export async function loadSettings(db: DrizzleDb): Promise<PlatformSettings> {
  return parseSettings(await settingsQuery(db).all());
}

// ── Short in-isolate cache for GET /api/settings ─────────────────────────────
// Every page load reads settings. A Worker isolate serves many requests, so it keeps the last read
// for SETTINGS_CACHE_TTL_MS. PATCH /api/settings refreshes the entry in its own isolate at once;
// other isolates may serve the previous values for at most the TTL. Keyed by the D1 binding, so
// separate databases (tests, environments) never share an entry.

export const SETTINGS_CACHE_TTL_MS = 30_000;
const cache = new WeakMap<object, { value: PlatformSettings; expiresAt: number }>();

const cacheKey = (db: DrizzleDb) => rawBinding(db.$client);

export async function loadSettingsCached(db: DrizzleDb, now = Date.now()): Promise<PlatformSettings> {
  const hit = cache.get(cacheKey(db));
  if (hit && hit.expiresAt > now) return hit.value;
  const value = await loadSettings(db);
  cache.set(cacheKey(db), { value, expiresAt: now + SETTINGS_CACHE_TTL_MS });
  return value;
}

/** Drops this isolate's cached settings (after a PATCH). */
export function invalidateSettingsCache(db: DrizzleDb): void {
  cache.delete(cacheKey(db));
}
