/**
 * Moving a slot (or a panel break) to a new time: the pure validation, shared by the Worker
 * (api/src/routes/slots.ts PATCH /api/slots/:id) and the demo backend (localCoreAdapter.updateSlot) so
 * both enforce the same rules and word the errors the same way. See docs/SLOT_EDITING.md.
 *
 * Wire format: the client sends `startMinuteIst` (minutes after midnight IST on the slot's own day,
 * 0..1439) and/or `durationMin`. Slots are defined in IST, so this avoids any time-zone parsing: the
 * server builds the UTC instants itself from `dateIst`. A field left out keeps its current value.
 *
 * Not checked here (the caller does it, because it needs the database): that nobody has booked the slot.
 * That check must be the guarded `UPDATE ... WHERE booked_count = 0` so it is race-safe.
 */
import { IST_ZONE, formatTimeRange } from './datetime';
import { rangesOverlap } from './interviewers';

export const SLOT_EDIT_STEP_MIN = 5;
export const SLOT_MIN_DURATION_MIN = 15;
export const SLOT_MAX_DURATION_MIN = 180;
/**
 * Interview slots may only be 45 or 60 minutes long: interview_slots.duration_min has a
 * CHECK (duration_min IN (45, 60)) (migration 0001) and SQLite cannot relax a CHECK without rebuilding
 * the table. Panel breaks are free (15-180) because their duration_min column is left unchanged.
 */
export const INTERVIEW_DURATIONS_MIN: readonly number[] = [45, 60];

/** Shown whenever a booking stops the edit (also used for the race-lost case). */
export const SLOT_BOOKED_MESSAGE =
  "Someone has booked this slot, so its time can't change. Cancel or move the booking first.";

const IST_OFFSET_MIN = 330;
const DAY_MIN = 24 * 60;

/** The other live slots/breaks of the same IST day (the one being edited excluded by the caller or by id). */
export interface SlotEditNeighbour {
  id: string;
  label: string;
  startUtc: string;
  endUtc: string;
}

export interface SlotEditInput {
  /** The slot being edited. */
  slot: { id: string; dateIst: string; startUtc: string; endUtc: string; slotType?: string };
  /** Requested new start, minutes after midnight IST. Omit to keep the current start. */
  startMinuteIst?: unknown;
  /** Requested new length in minutes. Omit to keep the current length. */
  durationMin?: unknown;
  /** Every non-CANCELLED slot and break of that day (may include the slot itself; it is skipped). */
  others: readonly SlotEditNeighbour[];
  /** Injected so tests are deterministic. */
  now?: Date;
}

export type SlotEditResult =
  | {
      ok: true;
      startUtc: string;
      endUtc: string;
      /** The new length (end - start). For a break the duration_min column is NOT updated, see above. */
      durationMin: number;
      startMinuteIst: number;
    }
  | { ok: false; code: 'VALIDATION_ERROR' | 'CONFLICT'; message: string };

const fail = (code: 'VALIDATION_ERROR' | 'CONFLICT', message: string): SlotEditResult => ({ ok: false, code, message });

/** Minutes after midnight IST of an instant (0..1439). */
export function istMinuteOfDay(utcIso: string | Date): number {
  const ms = new Date(utcIso).getTime() + IST_OFFSET_MIN * 60_000;
  return Math.floor((((ms % 86_400_000) + 86_400_000) % 86_400_000) / 60_000);
}

/** UTC ISO instant for `minutes` after midnight IST on `dateIst` ("YYYY-MM-DD"). */
export function istMinuteToUtcIso(dateIst: string, minutes: number): string {
  const [y, m, d] = dateIst.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, 0, minutes - IST_OFFSET_MIN)).toISOString();
}

/** "1:30–2:30 AM IST", the wording used in errors and the audit summary. */
export function formatIstRange(startUtc: string, endUtc: string): string {
  return `${formatTimeRange(startUtc, endUtc, IST_ZONE)} IST`;
}

/** Whole number in range, or null (rejects "", NaN, fractions, and non-numbers such as {} or "5"). */
function wholeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/**
 * Checks a requested time change and, when it is allowed, returns the new instants. Order matters only
 * for which message wins: shape first, then "in the past", then overlap.
 */
export function validateSlotTimeEdit(input: SlotEditInput): SlotEditResult {
  const { slot, others } = input;
  const now = (input.now ?? new Date()).getTime();

  // Past slots are history: bookings/evaluations for that day may reference them.
  if (new Date(slot.startUtc).getTime() <= now) {
    return fail('CONFLICT', "This slot has already started, so its time can't be changed.");
  }

  const currentStart = istMinuteOfDay(slot.startUtc);
  const currentDuration = Math.round((new Date(slot.endUtc).getTime() - new Date(slot.startUtc).getTime()) / 60_000);

  const start = input.startMinuteIst === undefined ? currentStart : wholeNumber(input.startMinuteIst);
  const duration = input.durationMin === undefined ? currentDuration : wholeNumber(input.durationMin);

  if (start === null || start < 0 || start >= DAY_MIN) {
    return fail('VALIDATION_ERROR', 'Choose a start time between 12:00 AM and 11:55 PM IST.');
  }
  if (start % SLOT_EDIT_STEP_MIN !== 0) {
    return fail('VALIDATION_ERROR', 'Start time must be on a 5-minute mark, for example 1:05 or 1:30.');
  }
  if (duration === null || duration < SLOT_MIN_DURATION_MIN || duration > SLOT_MAX_DURATION_MIN) {
    return fail(
      'VALIDATION_ERROR',
      `Length must be between ${SLOT_MIN_DURATION_MIN} and ${SLOT_MAX_DURATION_MIN} minutes.`,
    );
  }
  if (duration % SLOT_EDIT_STEP_MIN !== 0) {
    return fail('VALIDATION_ERROR', 'Length must be a multiple of 5 minutes.');
  }
  if (slot.slotType !== 'BREAK' && !INTERVIEW_DURATIONS_MIN.includes(duration)) {
    return fail('VALIDATION_ERROR', 'Interview slots can be 45 or 60 minutes long.');
  }
  // The slot must stay on its own IST Saturday (date_ist is not changed by an edit).
  if (start + duration > DAY_MIN) {
    return fail('VALIDATION_ERROR', 'The slot must end by midnight IST so it stays on the same Saturday.');
  }

  const startUtc = istMinuteToUtcIso(slot.dateIst, start);
  const endUtc = istMinuteToUtcIso(slot.dateIst, start + duration);

  if (new Date(startUtc).getTime() <= now) {
    return fail('VALIDATION_ERROR', 'The new start time is in the past. Choose a later time.');
  }

  // Touching ends (one ends 2:00, the next starts 2:00) are fine; rangesOverlap is strict.
  const clash = others.find((o) => o.id !== slot.id && rangesOverlap(startUtc, endUtc, o.startUtc, o.endUtc));
  if (clash) {
    return fail('CONFLICT', `That time overlaps ${clash.label} (${formatIstRange(clash.startUtc, clash.endUtc)}).`);
  }

  return { ok: true, startUtc, endUtc, durationMin: duration, startMinuteIst: start };
}
