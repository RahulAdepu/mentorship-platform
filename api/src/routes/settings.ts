import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';
import type { PlatformSettings } from '../../../shared/types';
import { AppError } from '../lib/errors';
import { ok } from '../lib/response';
import { sanitize } from '../lib/validate';
import { appendAudit } from '../db/audit';
import { authorize } from '../middleware/rbac';
import { invalidateSettingsCache, loadSettings, loadSettingsCached } from '../services/settings';
import { getDb } from '../db/drizzle';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

type SettingKey = keyof PlatformSettings;

function fail(message: string): never {
  throw new AppError('VALIDATION_ERROR', message);
}

function int(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function rubric(value: unknown): PlatformSettings['defaultRubric'] {
  // Same rules as src/lib/evaluations.ts validateRubric, which the Settings page applies client-side.
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) fail('A rubric needs between 1 and 12 criteria.');
  const ids = new Set<string>();
  return value.map((item: unknown) => {
    const r = (item ?? {}) as Record<string, unknown>;
    if (typeof item !== 'object' || typeof r.id !== 'string' || !/^[a-z0-9_]{2,40}$/.test(r.id) || ids.has(r.id)) {
      fail('Each criterion needs its own identifier.');
    }
    ids.add(r.id);
    const label = typeof r.label === 'string' ? sanitize(r.label, 80) : '';
    if (label.length < 2) fail('Each criterion needs a label.');
    const maxScore = int(r.maxScore, 'The maximum score', 2, 10);
    return { id: r.id, label, maxScore };
  });
}

function breaks(value: unknown): PlatformSettings['defaultBreaks'] {
  if (!Array.isArray(value) || value.length > 12) fail('Provide at most 12 breaks.');
  const ids = new Set<string>();
  return value.map((item: unknown) => {
    const b = (item ?? {}) as Record<string, unknown>;
    if (typeof item !== 'object' || typeof b.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(b.id) || ids.has(b.id)) {
      fail('Each break needs its own identifier.');
    }
    ids.add(b.id);
    const label = typeof b.label === 'string' ? sanitize(b.label, 60) : '';
    if (!label) fail('Each break needs a label.');
    const startMinuteIst = int(b.startMinuteIst, 'Break start', 0, 1440);
    const endMinuteIst = int(b.endMinuteIst, 'Break end', 0, 1440);
    if (endMinuteIst <= startMinuteIst) fail('A break must end after it starts.');
    return { id: b.id, label, startMinuteIst, endMinuteIst };
  });
}

/** One validator per known key; anything else in the patch is rejected. */
const VALIDATORS: { [K in SettingKey]: (v: unknown) => PlatformSettings[K] } = {
  bookingsOpen: (v) => (typeof v === 'boolean' ? v : fail('bookingsOpen must be true or false.')),
  registrationMode: (v) =>
    v === 'INVITE_ONLY' || v === 'OPEN_SELF_SIGNUP'
      ? v
      : fail('registrationMode must be INVITE_ONLY or OPEN_SELF_SIGNUP.'),
  defaultDurationMin: (v) => (v === 45 || v === 60 ? v : fail('Slot duration must be 45 or 60 minutes.')),
  bufferMinutes: (v) => int(v, 'Buffer time', 0, 60),
  windowStartHourIst: (v) => int(v, 'Start hour', 0, 23),
  windowEndHourIst: (v) => int(v, 'End hour', 1, 24),
  cancelCutoffHours: (v) => int(v, 'Cancellation cutoff', 0, 336),
  bookingDeadlineHours: (v) => int(v, 'Booking deadline', 0, 336),
  maxActiveBookingsPerCandidate: (v) => int(v, 'Active bookings per candidate', 1, 10),
  defaultCapacityPerSlot: (v) => (v === 1 ? v : fail('Each slot seats one candidate.')),
  defaultBreaks: breaks,
  defaultRubric: rubric,
  reminderLeadMinutes: (v) => int(v, 'Reminder lead time (minutes)', 0, 1440),
  foundersCanInterview: (v) => (typeof v === 'boolean' ? v : fail('foundersCanInterview must be true or false.')),
  autoAssignInterviewers: (v) => (typeof v === 'boolean' ? v : fail('autoAssignInterviewers must be true or false.')),
};

export function settingsRoutes() {
  const app = new Hono<HonoEnv>();

  // Every signed-in role reads settings: candidates (bookingsOpen, cutoffs), interviewers (rubric).
  // Served from a 30 s in-isolate cache (services/settings.ts); a PATCH refreshes it.
  app.get('/', async (c) => {
    return ok(c, await loadSettingsCached(getDb(c.env.DB)));
  });

  app.patch('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'settings.manage');
    const db = getDb(c.env.DB);

    const body = (await c.req.json().catch(() => null)) as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Send the settings to change as an object.');
    const entries = Object.entries(body as Record<string, unknown>);
    if (!entries.length) fail('No settings to change.');

    const clean: Partial<Record<SettingKey, unknown>> = {};
    for (const [key, value] of entries) {
      if (!Object.prototype.hasOwnProperty.call(VALIDATORS, key)) fail(`Unknown setting: ${sanitize(key, 40)}.`);
      clean[key as SettingKey] = VALIDATORS[key as SettingKey](value);
    }

    const current = await loadSettings(db);
    const start = (clean.windowStartHourIst ?? current.windowStartHourIst) as number;
    const end = (clean.windowEndHourIst ?? current.windowEndHourIst) as number;
    if (end <= start) fail('End hour must be greater than start hour (0–24 IST).');

    const now = new Date().toISOString();
    const keys = Object.keys(clean) as SettingKey[];
    // One batch = one transaction on D1: either the whole patch lands or none of it.
    await c.env.DB.batch(
      keys.map((key) =>
        c.env.DB.prepare(
          `INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        ).bind(key, JSON.stringify(clean[key]), actor.id, now),
      ),
    );
    invalidateSettingsCache(db);

    const before: Record<string, unknown> = {};
    for (const key of keys) before[key] = current[key];
    await appendAudit(
      db,
      actor,
      'settings.update',
      'system_settings',
      'global',
      `Updated settings: ${keys.join(', ')}`,
      { before, after: clean },
    );

    // Re-reads D1 and refills this isolate's cache with the saved values.
    return ok(c, await loadSettingsCached(db));
  });

  return app;
}
