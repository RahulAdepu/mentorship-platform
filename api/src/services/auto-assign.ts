// Automatic interviewer assignment: the database side.
//
// Called right after a booking is created (candidate booking, admin booking, reschedule, slot swap).
// It gives the new booking an interviewer who is already on the platform and free at that time.
// If nobody is free, or the "Assign interviewers automatically" setting is off, the booking simply
// stays unassigned and an admin picks someone on the Bookings page, exactly as before.
//
// Steps:
//   1. Read the booking, its slot and the settings.        (skip if already assigned / not confirmed)
//   2. Load everyone who could interview, with two facts each: busy at that time? how many upcoming?
//   3. Rank them with the shared rule (shared/auto-assign.ts): free, allowed role, fewest interviews.
//   4. Claim the best one with ONE guarded UPDATE that re-checks "still unassigned" and "still free".
//      If a booking made at the same moment took that person, the UPDATE changes nothing and we try
//      the next person. This is what keeps one interviewer from getting two interviews at once.
//   5. Email the interviewer and write an audit entry, same as a manual assignment.
//
// It never throws: a booking must not fail because auto-assignment had a problem. Errors are logged
// and the booking is left for an admin. Rules for admins: docs/INTERVIEWER_ASSIGNMENT.md.

import { sql } from 'drizzle-orm';
import type { Role, UserStatus } from '../../../shared/types';
import { rankInterviewers, type InterviewerCandidate } from '../../../shared/auto-assign';
import { FOUNDER_ROLES } from '../../../shared/interviewers';
import { appendAudit } from '../db/audit';
import type { DrizzleDb } from '../db/drizzle';
import { enqueueNotifications } from './notifications';
import { loadSettings } from './settings';

/** What happened, so callers and tests can tell an assignment from a skip. */
export type AutoAssignResult =
  | { assigned: true; interviewerId: string; interviewerName: string }
  | { assigned: false; reason: 'disabled' | 'not-needed' | 'nobody-free' | 'error' };

/** How many ranked people to try before giving up (only matters when bookings race). */
const MAX_ATTEMPTS = 5;

/** Step 1: the booking and its slot times, or null if the booking does not exist. */
async function loadBooking(db: DrizzleDb, bookingId: string) {
  const rows = await db.all<{
    status: string;
    interviewer_id: string | null;
    start_utc: string;
    end_utc: string;
    date_ist: string;
    label: string;
  }>(sql`
    SELECT b.status, b.interviewer_id, s.start_utc, s.end_utc, s.date_ist, s.label
    FROM bookings b JOIN interview_slots s ON s.id = b.slot_id
    WHERE b.id = ${bookingId}`);
  return rows[0] ?? null;
}

/**
 * Step 2: everyone whose role may interview (founders only when allowed), still active and not
 * merged into another account, with "busy at that time" and "upcoming interviews" worked out in
 * the same query, so this is one round trip however many interviewers there are.
 */
async function loadPool(
  db: DrizzleDb,
  booking: { id: string; startUtc: string; endUtc: string },
  foundersCanInterview: boolean,
): Promise<Array<InterviewerCandidate & { email: string }>> {
  const roles: Role[] = foundersCanInterview ? ['INTERVIEWER', ...FOUNDER_ROLES] : ['INTERVIEWER'];
  const nowIso = new Date().toISOString();
  const rows = await db.all<{
    id: string;
    full_name: string;
    email: string;
    role: Role;
    status: UserStatus;
    busy: number;
    upcoming: number;
  }>(sql`
    SELECT u.id, u.full_name, u.email, u.role, u.status,
      -- busy: another confirmed interview of theirs overlaps this booking's time
      EXISTS (
        SELECT 1 FROM bookings ob JOIN interview_slots os ON os.id = ob.slot_id
        WHERE ob.interviewer_id = u.id AND ob.status = 'CONFIRMED' AND ob.id <> ${booking.id}
          AND os.start_utc < ${booking.endUtc} AND os.end_utc > ${booking.startUtc}
      ) AS busy,
      -- upcoming: confirmed interviews of theirs that have not ended yet (for fair sharing)
      (
        SELECT COUNT(*) FROM bookings ub JOIN interview_slots us ON us.id = ub.slot_id
        WHERE ub.interviewer_id = u.id AND ub.status = 'CONFIRMED' AND us.end_utc > ${nowIso}
      ) AS upcoming
    FROM users u
    WHERE u.status = 'ACTIVE' AND u.merged_into_id IS NULL
      AND u.role IN (${sql.join(
        roles.map((r) => sql`${r}`),
        sql`, `,
      )})`);
  return rows.map((r) => ({
    id: r.id,
    fullName: r.full_name,
    email: r.email,
    role: r.role,
    status: r.status,
    busyAtThatTime: Boolean(r.busy),
    upcomingInterviews: Number(r.upcoming) || 0,
  }));
}

/**
 * Step 4: give the booking to this interviewer only if, at this exact moment, the booking is still
 * confirmed and unassigned AND the interviewer still has no overlapping confirmed interview.
 * Returns true when the booking was claimed. One statement, so two racing bookings cannot both win.
 */
async function claim(
  db: DrizzleDb,
  booking: { id: string; startUtc: string; endUtc: string },
  interviewerId: string,
): Promise<boolean> {
  const result = await db.run(sql`
    UPDATE bookings SET interviewer_id = ${interviewerId}, updated_at = ${new Date().toISOString()}
    WHERE id = ${booking.id} AND status = 'CONFIRMED' AND interviewer_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM bookings ob JOIN interview_slots os ON os.id = ob.slot_id
        WHERE ob.interviewer_id = ${interviewerId} AND ob.status = 'CONFIRMED' AND ob.id <> ${booking.id}
          AND os.start_utc < ${booking.endUtc} AND os.end_utc > ${booking.startUtc}
      )`);
  return ((result as { meta?: { changes?: number } }).meta?.changes ?? 0) === 1;
}

/**
 * Assigns an interviewer to a newly created booking if possible. Safe to call more than once:
 * a booking that already has an interviewer is left alone.
 */
export async function autoAssignInterviewer(db: DrizzleDb, bookingId: string): Promise<AutoAssignResult> {
  try {
    const settings = await loadSettings(db);
    if (settings.autoAssignInterviewers === false) return { assigned: false, reason: 'disabled' };

    const row = await loadBooking(db, bookingId);
    if (!row || row.status !== 'CONFIRMED' || row.interviewer_id) return { assigned: false, reason: 'not-needed' };
    const booking = { id: bookingId, startUtc: row.start_utc, endUtc: row.end_utc };

    const pool = await loadPool(db, booking, Boolean(settings.foundersCanInterview));
    const ranked = rankInterviewers(pool, settings.foundersCanInterview);

    for (const person of ranked.slice(0, MAX_ATTEMPTS)) {
      if (!(await claim(db, booking, person.id))) continue; // taken a moment ago: try the next person

      // Step 5: tell the interviewer and record it, like a manual assignment does.
      await enqueueNotifications(db, [
        {
          channel: 'EMAIL',
          template: 'interviewer.assigned',
          entityId: bookingId,
          email: person.email,
          payload: { recipientRole: 'INTERVIEWER' },
        },
      ]);
      await appendAudit(
        db,
        null, // the platform did it, not a person: shown as "system" in the audit log
        'bookings.autoAssignInterviewer',
        'bookings',
        bookingId,
        `Automatically assigned ${person.fullName} (${row.date_ist} ${row.label})`,
        { interviewerId: person.id },
      );
      return { assigned: true, interviewerId: person.id, interviewerName: person.fullName };
    }
    return { assigned: false, reason: 'nobody-free' };
  } catch (err) {
    // Never break the booking itself; an admin can still assign someone by hand.
    console.error(
      JSON.stringify({
        event: 'auto_assign_failed',
        bookingId,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return { assigned: false, reason: 'error' };
  }
}
