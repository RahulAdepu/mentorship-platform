/**
 * Shared rules for slot switch requests: admin requests (no counterparty) and peer swaps
 * (counterparty_booking_id set). See docs/SLOT_SWAPS.md.
 */
import { and, eq, inArray, isNotNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';

/** Stored statuses that still count as an open request. */
export const OPEN_SWITCH_STATUSES = ['PENDING', 'COUNTERPARTY_ACCEPTED'];

export type SwitchRequestKind = 'SWAP' | 'ADMIN';

export const switchRequestKind = (r: { counterpartyBookingId: string | null }): SwitchRequestKind =>
  r.counterpartyBookingId ? 'SWAP' : 'ADMIN';

/** A swap closes at the earlier of the two slots' booking cut-offs; admin requests never expire. */
export function swapExpiresAt(
  r: { counterpartyBookingId: string | null },
  currentDeadline: string | null | undefined,
  targetDeadline: string | null | undefined,
): string | null {
  if (!r.counterpartyBookingId) return null;
  const deadlines = [currentDeadline, targetDeadline].filter((d): d is string => !!d);
  if (!deadlines.length) return null;
  return deadlines.reduce((a, b) => (new Date(a).getTime() <= new Date(b).getTime() ? a : b));
}

/** The status shown and enforced: an open swap past its window reads as EXPIRED (storage is unchanged). */
export function effectiveSwitchStatus(status: string, expiresAt: string | null, nowMs = Date.now()): string {
  if (expiresAt && OPEN_SWITCH_STATUSES.includes(status) && nowMs > new Date(expiresAt).getTime()) return 'EXPIRED';
  return status;
}

/**
 * Statements that close every open request involving a booking that is being cancelled, moved or
 * finished: its own requests become CANCELLED and swaps asked of it become EXPIRED. Run them in the
 * same batch as the booking change.
 */
export function closeOpenRequestsStmts(db: DrizzleDb, bookingId: string, now: string) {
  const r = schema.slotSwitchRequests;
  return [
    // Swaps whose window already closed are recorded as EXPIRED first, never as CANCELLED.
    expireLapsedSwapsStmt(db, now),
    db
      .update(r)
      .set({ status: 'CANCELLED', updatedAt: now })
      .where(and(eq(r.requesterBookingId, bookingId), inArray(r.status, OPEN_SWITCH_STATUSES))),
    db
      .update(r)
      .set({ status: 'EXPIRED', reviewNote: SWAP_BOOKING_CHANGED_NOTE, updatedAt: now })
      .where(and(eq(r.counterpartyBookingId, bookingId), inArray(r.status, OPEN_SWITCH_STATUSES))),
  ] as const;
}

/** review_note of a swap that expired because its booking-cut-off passed. */
export const SWAP_WINDOW_CLOSED_NOTE = 'The swap window closed.';
/** review_note of a swap that expired because the other booking was cancelled or moved. */
export const SWAP_BOOKING_CHANGED_NOTE = 'The other booking changed.';

/**
 * Records every open swap past its window (the earlier slot cut-off) as EXPIRED, so it can never
 * come back if a deadline later moves. Run before reading or changing switch requests.
 */
export function expireLapsedSwapsStmt(db: DrizzleDb, now: string) {
  const r = schema.slotSwitchRequests;
  const s = schema.interviewSlots;
  const lapsedSlots = db.select({ id: s.id }).from(s).where(lt(s.bookingDeadlineUtc, now));
  const lapsedBookings = db
    .select({ id: schema.bookings.id })
    .from(schema.bookings)
    .innerJoin(s, eq(schema.bookings.slotId, s.id))
    .where(lt(s.bookingDeadlineUtc, now));
  return db
    .update(r)
    .set({ status: 'EXPIRED', reviewNote: SWAP_WINDOW_CLOSED_NOTE, updatedAt: now })
    .where(
      and(
        isNotNull(r.counterpartyBookingId),
        inArray(r.status, OPEN_SWITCH_STATUSES),
        or(inArray(r.targetSlotId, lapsedSlots), inArray(r.requesterBookingId, lapsedBookings)),
      ),
    );
}

export async function expireLapsedSwaps(db: DrizzleDb): Promise<void> {
  await expireLapsedSwapsStmt(db, new Date().toISOString()).run();
}

/**
 * True only inside the batch that just approved this request (status, reviewer and timestamp all
 * match). An approval batch puts its audit row (auditStatement with this guard) straight after the
 * guarded approval: if a withdrawal, another answer or a second reviewer got there first, that row
 * fails NOT NULL before any booking is touched and the whole batch rolls back.
 */
export function approvedInThisBatch(reqId: string, actorId: string, now: string): SQL {
  return sql`EXISTS (SELECT 1 FROM slot_switch_requests WHERE id = ${reqId} AND status = 'APPROVED' AND reviewed_by = ${actorId} AND updated_at = ${now})`;
}

/** The batch aborted because the approval it depends on did not land. */
export function isApprovalGuardFailure(errText: string): boolean {
  return /NOT NULL constraint failed: audit_logs\.actor_id/.test(errText);
}

/** A status change on a request matched no open row: someone else answered or withdrew it first. */
export const ALREADY_ANSWERED_MESSAGE = 'This request was already answered or withdrawn.';
