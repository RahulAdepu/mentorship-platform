/**
 * Rules for which date groups start open in a grouped list (see docs/BOOKINGS_VIEW.md).
 * Pure functions, no React, so they are easy to unit test.
 */

/** More than this many current/future date groups and only the nearest one starts open. */
export const MAX_OPEN_BY_DEFAULT = 3;

/**
 * Returns the group keys ("YYYY-MM-DD", in the displayed zone) that should start expanded.
 *  - Groups before `todayKey` (the past) always start collapsed.
 *  - If there are MAX_OPEN_BY_DEFAULT or fewer current/future groups, all of them start open.
 *  - Otherwise only the nearest one (the earliest key on or after today) starts open.
 */
export function defaultOpenKeys(keys: readonly string[], todayKey: string): Set<string> {
  const current = keys.filter((k) => k >= todayKey).sort();
  if (current.length <= MAX_OPEN_BY_DEFAULT) return new Set(current);
  return new Set(current.slice(0, 1));
}
