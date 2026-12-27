// Automatic interviewer assignment: the decision rule only.
//
// When a booking is made, the platform picks an interviewer for it straight away so an admin does
// not have to. If nobody is free, the booking stays unassigned and an admin assigns someone later
// on the Bookings page, exactly as before.
//
// This file is pure logic: no database, no network, no dates read from the clock. It gets a list of
// people and returns who should interview (or nobody). That keeps it easy to read and to test, and
// lets the Worker (api/src/services/auto-assign.ts) and the local demo adapter
// (src/services/adapters/localCoreAdapter.ts) share one rule.
//
// Full description for admins: docs/INTERVIEWER_ASSIGNMENT.md ("Automatic assignment").

import { canInterview } from './interviewers';
import type { Role, UserStatus } from './types';

/** One person the platform could assign, with the facts the rule needs about them. */
export interface InterviewerCandidate {
  id: string;
  fullName: string;
  role: Role;
  status: UserStatus;
  /** True if they already have a confirmed interview that overlaps this booking's time. */
  busyAtThatTime: boolean;
  /** How many confirmed interviews they have from now on (used to share work fairly). */
  upcomingInterviews: number;
}

/**
 * Who may be picked at all. Someone is eligible only when ALL of these hold:
 *  1. their account is ACTIVE (not invited, suspended or merged away);
 *  2. their role may interview: INTERVIEWER, or FOUNDER / CO_FOUNDER when the
 *     "Founders can interview" setting is on (same rule as manual assignment);
 *  3. they are free: no other confirmed interview overlapping this one.
 */
export function isEligible(person: InterviewerCandidate, foundersCanInterview: boolean | undefined): boolean {
  if (person.status !== 'ACTIVE') return false;
  if (!canInterview(person.role, foundersCanInterview)) return false;
  if (person.busyAtThatTime) return false;
  return true;
}

/**
 * Puts eligible people in the order they should be tried, best first:
 *  1. fewest upcoming interviews first, so work is spread evenly;
 *  2. on a tie, alphabetical by name, so the result is predictable;
 *  3. on a full tie, by id, so the order never depends on how the list arrived.
 *
 * The Worker tries them in this order: if the first one is taken by a booking made at the same
 * moment, it moves on to the next (see api/src/services/auto-assign.ts).
 */
export function rankInterviewers<T extends InterviewerCandidate>(
  people: readonly T[],
  foundersCanInterview: boolean | undefined,
): T[] {
  return people
    .filter((p) => isEligible(p, foundersCanInterview))
    .sort(
      (a, b) =>
        a.upcomingInterviews - b.upcomingInterviews || a.fullName.localeCompare(b.fullName) || a.id.localeCompare(b.id),
    );
}

/** The single best person to assign, or null when nobody is eligible (the booking stays unassigned). */
export function chooseInterviewer<T extends InterviewerCandidate>(
  people: readonly T[],
  foundersCanInterview: boolean | undefined,
): T | null {
  return rankInterviewers(people, foundersCanInterview)[0] ?? null;
}
