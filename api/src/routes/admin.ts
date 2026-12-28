import { Hono } from 'hono';
import { and, asc, count, desc, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { generateId } from '../lib/crypto';
import { sanitize } from '../lib/validate';
import { ok, okPage } from '../lib/response';
import { afterCondition, readPage, toPage, type SortKey } from '../lib/pagination';
import { appendAudit, auditStatement } from '../db/audit';
import { authorize } from '../middleware/rbac';
import { loadSettings } from '../services/settings';
import { autoAssignInterviewer } from '../services/auto-assign';
import { canInterview, interviewerBusyMessage, notAnInterviewerMessage } from '../../../shared/interviewers';
import { enqueueNotifications, interviewerReleaseItems, notificationsForBooking } from '../services/notifications';
import { getDb, type DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';
import { slotSummaryFields, toBookingDTO } from './bookings';
import {
  ALREADY_ANSWERED_MESSAGE,
  OPEN_SWITCH_STATUSES,
  approvedInThisBatch,
  closeOpenRequestsStmts,
  effectiveSwitchStatus,
  expireLapsedSwaps,
  isApprovalGuardFailure,
  swapExpiresAt,
  switchRequestKind,
} from '../services/switch-requests';
import { formatHandle } from '../../../shared/username';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

type WaitlistRow = typeof schema.waitlists.$inferSelect;

const OFFER_TTL_MS = 24 * 3600 * 1000;
const WAITLIST_TRANSITIONS: Record<string, string[]> = {
  WAITING: ['OFFERED', 'EXPIRED', 'CANCELLED'],
  OFFERED: ['CONVERTED', 'EXPIRED', 'CANCELLED'],
};

const slots = schema.interviewSlots;
const candidateUser = alias(schema.users, 'cu');
const interviewerUser = alias(schema.users, 'iu');
const currentSlot = alias(schema.interviewSlots, 'cs');
const targetSlot = alias(schema.interviewSlots, 'ts');
const counterpartyBooking = alias(schema.bookings, 'cb');
const counterpartyUser = alias(schema.users, 'cpu');

const WAITLIST_ORDER: SortKey[] = [
  { column: schema.waitlists.targetDateIst, dir: 'desc' },
  { column: schema.waitlists.position, dir: 'asc' },
  { column: schema.waitlists.id, dir: 'asc' },
];
const SWITCH_ORDER: SortKey[] = [
  { column: schema.slotSwitchRequests.createdAt, dir: 'desc' },
  { column: schema.slotSwitchRequests.id, dir: 'desc' },
];

function resolveWaitlistStatus(w: Pick<WaitlistRow, 'status' | 'offerExpiresAt'>): string {
  if (w.status === 'OFFERED' && w.offerExpiresAt && new Date(w.offerExpiresAt).getTime() < Date.now()) return 'EXPIRED';
  return w.status;
}

function adminWaitlistQuery(db: DrizzleDb) {
  return db
    .select({
      w: schema.waitlists,
      slotDateIst: slots.dateIst,
      slotLabel: slots.label,
      candidateName: schema.users.fullName,
    })
    .from(schema.waitlists)
    .leftJoin(slots, eq(schema.waitlists.preferredSlotId, slots.id))
    .leftJoin(schema.users, eq(schema.waitlists.candidateId, schema.users.id));
}

function toAdminWaitlistDTO(row: {
  w: WaitlistRow;
  slotDateIst: string | null;
  slotLabel: string | null;
  candidateName: string | null;
}) {
  const w = row.w;
  return {
    id: w.id,
    candidateId: w.candidateId,
    candidateName: row.candidateName ?? '',
    targetDateIst: w.targetDateIst,
    preferredSlotId: w.preferredSlotId || null,
    preferredSlotLabel: row.slotDateIst ? `${row.slotDateIst} · ${row.slotLabel}` : null,
    status: resolveWaitlistStatus(w),
    position: Number(w.position),
    offerExpiresAt: w.offerExpiresAt || null,
    createdAt: w.createdAt,
  };
}

/** A booking as the admin pages see it: the full BookingDTO plus candidate/interviewer identity. */
async function adminBookingDTO(db: DrizzleDb, bookingId: string) {
  const row = await db
    .select({
      b: schema.bookings,
      s: slotSummaryFields,
      candidateName: candidateUser.fullName,
      candidateEmail: candidateUser.email,
      interviewerName: interviewerUser.fullName,
    })
    .from(schema.bookings)
    .leftJoin(slots, eq(schema.bookings.slotId, slots.id))
    .leftJoin(candidateUser, eq(schema.bookings.candidateId, candidateUser.id))
    .leftJoin(interviewerUser, eq(schema.bookings.interviewerId, interviewerUser.id))
    .where(eq(schema.bookings.id, bookingId))
    .get();
  if (!row) throw new AppError('NOT_FOUND', 'Booking not found.');
  return toBookingDTO(row.b, row.s, true, row);
}

function adminSwitchRequestQuery(db: DrizzleDb) {
  return db
    .select({
      r: schema.slotSwitchRequests,
      currentDate: currentSlot.dateIst,
      currentLabel: currentSlot.label,
      currentStart: currentSlot.startUtc,
      currentEnd: currentSlot.endUtc,
      targetDate: targetSlot.dateIst,
      targetLabel: targetSlot.label,
      targetStart: targetSlot.startUtc,
      targetEnd: targetSlot.endUtc,
      currentDeadline: currentSlot.bookingDeadlineUtc,
      targetDeadline: targetSlot.bookingDeadlineUtc,
      requesterName: schema.users.fullName,
      counterpartyName: counterpartyUser.fullName,
      requesterUsername: schema.users.username,
      counterpartyUsername: counterpartyUser.username,
    })
    .from(schema.slotSwitchRequests)
    .leftJoin(schema.bookings, eq(schema.slotSwitchRequests.requesterBookingId, schema.bookings.id))
    .leftJoin(currentSlot, eq(schema.bookings.slotId, currentSlot.id))
    .leftJoin(targetSlot, eq(schema.slotSwitchRequests.targetSlotId, targetSlot.id))
    .leftJoin(schema.users, eq(schema.slotSwitchRequests.requesterId, schema.users.id))
    .leftJoin(counterpartyBooking, eq(schema.slotSwitchRequests.counterpartyBookingId, counterpartyBooking.id))
    .leftJoin(counterpartyUser, eq(counterpartyBooking.candidateId, counterpartyUser.id));
}

/**
 * Staff see real names (requesterName, counterpartyName) plus each username; requesterShortName is the
 * @username candidates see. `kind` tells swaps (read-only) from admin requests.
 */
function toAdminSwitchRequestDTO(row: {
  r: typeof schema.slotSwitchRequests.$inferSelect;
  currentDate: string | null;
  currentLabel: string | null;
  currentStart: string | null;
  currentEnd: string | null;
  targetDate: string | null;
  targetLabel: string | null;
  targetStart: string | null;
  targetEnd: string | null;
  currentDeadline: string | null;
  targetDeadline: string | null;
  requesterName: string | null;
  requesterUsername: string | null;
  counterpartyName: string | null;
  counterpartyUsername: string | null;
}) {
  const r = row.r;
  const kind = switchRequestKind(r);
  const expiresAt = swapExpiresAt(r, row.currentDeadline, row.targetDeadline);
  return {
    id: r.id,
    requesterBookingId: r.requesterBookingId,
    requesterId: r.requesterId,
    requesterName: row.requesterName ?? '',
    currentSlotLabel: row.currentDate ? `${row.currentDate} · ${row.currentLabel}` : '',
    targetSlotId: r.targetSlotId || null,
    targetSlotLabel: row.targetDate ? `${row.targetDate} · ${row.targetLabel}` : null,
    currentSlotStartUtc: row.currentStart || null,
    currentSlotEndUtc: row.currentEnd || null,
    targetSlotStartUtc: row.targetStart || null,
    targetSlotEndUtc: row.targetEnd || null,
    reason: r.reason ?? '',
    status: effectiveSwitchStatus(r.status, expiresAt),
    reviewNote: r.reviewNote ?? '',
    createdAt: r.createdAt,
    kind,
    counterpartyBookingId: r.counterpartyBookingId || null,
    counterpartyName: kind === 'SWAP' ? (row.counterpartyName ?? '') : null,
    counterpartyUsername: kind === 'SWAP' ? (row.counterpartyUsername ?? null) : null,
    requesterUsername: row.requesterUsername ?? null,
    requesterShortName: formatHandle(row.requesterUsername),
    expiresAt,
  };
}

async function getUserEmail(db: DrizzleDb, userId: string): Promise<string | null> {
  const u = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, userId)).get();
  return u ? u.email : null;
}

export function adminRoutes() {
  const app = new Hono<HonoEnv>();

  app.post('/bookings', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.manage_all');
    const ddb = getDb(c.env.DB);
    const body = await readJsonObject(c);

    const candidate = await ddb
      .select()
      .from(schema.users)
      .where(
        and(
          eq(schema.users.id, String(body.candidateId ?? '')),
          eq(schema.users.role, 'CANDIDATE'),
          ne(schema.users.status, 'SUSPENDED'),
        ),
      )
      .get();
    if (!candidate) throw new AppError('VALIDATION_ERROR', 'Choose a candidate account that is not suspended.');

    const slot = await ddb
      .select()
      .from(slots)
      .where(eq(slots.id, String(body.slotId ?? '')))
      .get();
    if (
      !slot ||
      slot.slotType === 'BREAK' ||
      slot.status !== 'OPEN' ||
      Number(slot.bookedCount ?? 0) >= Number(slot.capacity ?? 0)
    ) {
      throw new AppError('SLOT_FULL', 'This slot is unavailable for booking.');
    }
    // Admins may skip the booking deadline and the closed flag, but not book an interview that
    // has already started (docs/API_CONTRACT.md, admin.manualBooking).
    if (new Date(slot.startUtc).getTime() <= Date.now()) {
      throw new AppError('CUTOFF_PASSED', 'This slot has already started.');
    }

    const settings = await loadSettings(ddb);
    const now = new Date().toISOString();
    const activeCount = await ddb
      .select({ cnt: count() })
      .from(schema.bookings)
      .innerJoin(slots, eq(schema.bookings.slotId, slots.id))
      .where(
        and(
          eq(schema.bookings.candidateId, candidate.id),
          eq(schema.bookings.status, 'CONFIRMED'),
          gt(slots.endUtc, now),
        ),
      )
      .get();
    if ((activeCount?.cnt ?? 0) >= settings.maxActiveBookingsPerCandidate) {
      throw new AppError('DUPLICATE_BOOKING', 'This candidate already has an active booking.');
    }

    const bookingId = generateId('bkg');
    const idemKey = generateId('manual');

    // booked_count / FULL status follow from the insert via triggers (migration 0004); an
    // over-capacity insert aborts with SLOT_FULL.
    await ddb
      .insert(schema.bookings)
      .values({
        id: bookingId,
        slotId: slot.id,
        candidateId: candidate.id,
        status: 'CONFIRMED',
        attendance: 'PENDING',
        topicNote: sanitize(body.topicNote, 300),
        cancelReason: '',
        calendarSyncStatus: 'PENDING',
        idempotencyKey: idemKey,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    await enqueueNotifications(
      ddb,
      notificationsForBooking(candidate.email, bookingId, 'booking.confirmed', 'CONFIRMED'),
    );
    await appendAudit(
      ddb,
      actor,
      'bookings.manualCreate',
      'bookings',
      bookingId,
      `Booked ${candidate.email} into ${slot.dateIst} ${slot.label}`,
    );
    // Give the booking a free interviewer straight away; left blank for an admin if nobody is free.
    await autoAssignInterviewer(ddb, bookingId);

    // Full BookingDTO (slotDurationMin, cancelReason, calendarSyncStatus, rescheduledFromId were missing).
    return ok(c, await adminBookingDTO(ddb, bookingId), 201);
  });

  app.post('/bookings/:id/assign', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.manage_all');
    const ddb = getDb(c.env.DB);
    const bookingId = c.req.param('id');
    const body = await readJsonObject(c);

    const booking = await ddb.select().from(schema.bookings).where(eq(schema.bookings.id, bookingId)).get();
    if (!booking) throw new AppError('NOT_FOUND', 'Booking not found.');
    if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'Only confirmed bookings can be assigned.');

    const slot = await ddb.select().from(slots).where(eq(slots.id, booking.slotId)).get();
    if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');

    const interviewerId = body.interviewerId ? String(body.interviewerId) : null;
    if (interviewerId === (booking.interviewerId || null)) {
      return ok(c, await adminBookingDTO(ddb, bookingId));
    }

    if (interviewerId) {
      // Only INTERVIEWER accounts, plus FOUNDER / CO_FOUNDER when foundersCanInterview is on
      // (shared/interviewers.ts; docs/INTERVIEWER_ASSIGNMENT.md). An existing assignment to a founder
      // is left alone above (same id = no-op) and can always be changed to someone allowed.
      const { foundersCanInterview } = await loadSettings(ddb);
      const interviewer = await ddb
        .select()
        .from(schema.users)
        .where(and(eq(schema.users.id, interviewerId), eq(schema.users.status, 'ACTIVE')))
        .get();
      if (!interviewer || !canInterview(interviewer.role, foundersCanInterview)) {
        throw new AppError('VALIDATION_ERROR', notAnInterviewerMessage(foundersCanInterview));
      }

      // One interview at a time: any other CONFIRMED booking of theirs whose slot overlaps this one,
      // including another seat of the same slot (a 2-seat slot needs two different interviewers).
      const clash = await ddb
        .select({ startUtc: slots.startUtc, endUtc: slots.endUtc, candidateName: candidateUser.fullName })
        .from(schema.bookings)
        .innerJoin(slots, eq(schema.bookings.slotId, slots.id))
        .leftJoin(candidateUser, eq(schema.bookings.candidateId, candidateUser.id))
        .where(
          and(
            ne(schema.bookings.id, bookingId),
            eq(schema.bookings.interviewerId, interviewerId),
            eq(schema.bookings.status, 'CONFIRMED'),
            lt(slots.startUtc, slot.endUtc),
            gt(slots.endUtc, slot.startUtc),
          ),
        )
        .get();
      if (clash) throw new AppError('CONFLICT', interviewerBusyMessage(interviewer.fullName, clash));

      const now = new Date().toISOString();
      await ddb
        .update(schema.bookings)
        .set({ interviewerId, updatedAt: now })
        .where(eq(schema.bookings.id, bookingId))
        .run();

      await enqueueNotifications(ddb, [
        {
          channel: 'EMAIL',
          template: 'interviewer.assigned',
          entityId: bookingId,
          email: interviewer.email,
          payload: { recipientRole: 'INTERVIEWER' },
        },
      ]);
      await appendAudit(
        ddb,
        actor,
        'bookings.assignInterviewer',
        'bookings',
        bookingId,
        `Assigned ${interviewer.fullName}`,
        { interviewerId },
      );
    } else {
      const now = new Date().toISOString();
      await ddb
        .update(schema.bookings)
        .set({ interviewerId: null, updatedAt: now })
        .where(eq(schema.bookings.id, bookingId))
        .run();
      await appendAudit(ddb, actor, 'bookings.assignInterviewer', 'bookings', bookingId, 'Removed the interviewer');
    }

    // The admin client expects the updated BookingDTO (src/services/contract.ts assignInterviewer).
    return ok(c, await adminBookingDTO(ddb, bookingId));
  });

  app.get('/waitlists', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'waitlist.manage_all');
    const ddb = getDb(c.env.DB);

    const page = readPage(c, WAITLIST_ORDER);

    const rows = await adminWaitlistQuery(ddb)
      .where(afterCondition(WAITLIST_ORDER, page.after))
      .orderBy(desc(schema.waitlists.targetDateIst), asc(schema.waitlists.position), asc(schema.waitlists.id))
      .limit(page.limit + 1)
      .all();
    const { items, nextCursor } = toPage(rows, page, (r) => [r.w.targetDateIst, r.w.position, r.w.id]);
    return okPage(c, { items: items.map(toAdminWaitlistDTO), nextCursor });
  });

  app.patch('/waitlists/:id', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'waitlist.manage_all');
    const ddb = getDb(c.env.DB);
    const waitlistId = c.req.param('id');
    const body = await readJsonObject(c);

    const entry = await ddb.select().from(schema.waitlists).where(eq(schema.waitlists.id, waitlistId)).get();
    if (!entry) throw new AppError('NOT_FOUND', 'Waitlist entry not found.');

    const current = resolveWaitlistStatus(entry);
    const next = String(body.status);
    const allowed = WAITLIST_TRANSITIONS[current] || [];
    if (!allowed.includes(next)) {
      throw new AppError('CONFLICT', `This waitlist entry cannot go from ${current} to ${next}.`);
    }

    if (next === 'CONVERTED') {
      const booked = await ddb
        .select({ id: schema.bookings.id })
        .from(schema.bookings)
        .innerJoin(slots, eq(schema.bookings.slotId, slots.id))
        .where(
          and(
            eq(schema.bookings.candidateId, entry.candidateId),
            eq(schema.bookings.status, 'CONFIRMED'),
            eq(slots.dateIst, entry.targetDateIst),
          ),
        )
        .get();
      if (!booked)
        throw new AppError('CONFLICT', 'Book the candidate on this date before marking the entry converted.');
    }

    const now = new Date().toISOString();
    const offerExpiresAt = next === 'OFFERED' ? new Date(Date.now() + OFFER_TTL_MS).toISOString() : null;

    await ddb
      .update(schema.waitlists)
      .set({
        status: next as WaitlistRow['status'],
        offerExpiresAt: sql`COALESCE(${offerExpiresAt}, ${schema.waitlists.offerExpiresAt})`,
        updatedAt: now,
      })
      .where(eq(schema.waitlists.id, waitlistId))
      .run();

    if (next === 'OFFERED') {
      const email = await getUserEmail(ddb, entry.candidateId);
      if (email) {
        await enqueueNotifications(ddb, [
          { channel: 'EMAIL', template: 'waitlist.offered', entityId: waitlistId, email },
        ]);
      }
    }

    await appendAudit(ddb, actor, 'waitlist.updateStatus', 'waitlists', waitlistId, `${current} → ${next}`);

    const updated = await adminWaitlistQuery(ddb).where(eq(schema.waitlists.id, waitlistId)).get();
    return ok(c, toAdminWaitlistDTO(updated!));
  });

  app.get('/switch-requests', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'switch_requests.approve');
    const ddb = getDb(c.env.DB);
    await expireLapsedSwaps(ddb);

    const page = readPage(c, SWITCH_ORDER);

    const rows = await adminSwitchRequestQuery(ddb)
      .where(afterCondition(SWITCH_ORDER, page.after))
      .orderBy(desc(schema.slotSwitchRequests.createdAt), desc(schema.slotSwitchRequests.id))
      .limit(page.limit + 1)
      .all();
    const { items, nextCursor } = toPage(rows, page, (r) => [r.r.createdAt, r.r.id]);
    return okPage(c, { items: items.map(toAdminSwitchRequestDTO), nextCursor });
  });

  app.post('/switch-requests/:id/review', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'switch_requests.approve');
    const ddb = getDb(c.env.DB);
    const reqId = c.req.param('id');
    const body = await readJsonObject(c);

    const approve = body.decision === 'APPROVE';
    if (!approve && body.decision !== 'REJECT') throw new AppError('VALIDATION_ERROR', 'Choose approve or reject.');
    const note = sanitize(body.reviewNote, 300);
    if (!approve && note.length < 3)
      throw new AppError('VALIDATION_ERROR', 'Add a short note explaining the rejection.');
    // The admin may move the candidate into any free slot, not only the one they asked for.
    const overrideSlotId = sanitize(body.targetSlotId, 40);

    await expireLapsedSwaps(ddb);
    const entry = await ddb
      .select()
      .from(schema.slotSwitchRequests)
      .where(eq(schema.slotSwitchRequests.id, reqId))
      .get();
    if (!entry) throw new AppError('NOT_FOUND', 'Switch request not found.');
    // Swaps are settled between the two candidates; admins only see them (docs/SLOT_SWAPS.md).
    if (switchRequestKind(entry) === 'SWAP') {
      throw new AppError('CONFLICT', 'Candidates settle swaps themselves.');
    }
    if (!OPEN_SWITCH_STATUSES.includes(entry.status)) {
      throw new AppError('CONFLICT', 'This switch request is already resolved.');
    }

    const booking = await ddb
      .select()
      .from(schema.bookings)
      .where(eq(schema.bookings.id, entry.requesterBookingId))
      .get();
    if (!booking) throw new AppError('NOT_FOUND', 'Booking not found.');

    const now = new Date().toISOString();
    // Every review only applies to a still-open row: a request withdrawn or reviewed concurrently
    // is refused below (CONFLICT, no email).
    const stillOpen = and(
      eq(schema.slotSwitchRequests.id, reqId),
      inArray(schema.slotSwitchRequests.status, OPEN_SWITCH_STATUSES),
    );

    if (approve) {
      if (booking.status !== 'CONFIRMED')
        throw new AppError('CONFLICT', 'The original booking is no longer confirmed.');
      const newSlotId = overrideSlotId || entry.targetSlotId;
      if (!newSlotId) throw new AppError('VALIDATION_ERROR', 'Choose a slot to move the candidate to.');
      if (newSlotId === booking.slotId) {
        throw new AppError('VALIDATION_ERROR', 'Choose a slot other than the candidate’s current one.');
      }
      const newSlot = await ddb.select().from(slots).where(eq(slots.id, newSlotId)).get();
      if (!newSlot) throw new AppError('NOT_FOUND', 'Slot not found.');
      // A free, open interview slot (requests can wait for review past a start; checked next).
      if (
        newSlot.slotType !== 'INTERVIEW' ||
        newSlot.status !== 'OPEN' ||
        Number(newSlot.bookedCount ?? 0) >= Number(newSlot.capacity ?? 0)
      ) {
        throw new AppError('SLOT_FULL', 'Target slot is unavailable.');
      }
      // Never move a booking into the past (kept from before: CUTOFF_PASSED, pinned by e2e-findings).
      if (new Date(newSlot.startUtc).getTime() <= Date.now()) {
        throw new AppError('CUTOFF_PASSED', 'The requested slot has already started.');
      }

      const newBookingId = generateId('bkg');
      const idemKey = `switch_${reqId}`;
      const summary = `APPROVED${note ? ': ' + note : ''}`;

      // Approval (recording the chosen slot), its audit row, old-booking close and the new booking:
      // one atomic D1 batch. Slot counters follow via triggers (migration 0004). The audit row is
      // guarded on this approval having landed: a request withdrawn, rejected or approved by someone
      // else in the meantime fails it (NOT NULL) before any booking is touched. If the booking was
      // closed concurrently (cancel, reschedule), the close aborts the batch: BOOKING_NOT_CONFIRMED.
      try {
        await ddb.batch([
          ddb
            .update(schema.slotSwitchRequests)
            .set({
              status: 'APPROVED',
              targetSlotId: newSlot.id,
              reviewedBy: actor.id,
              reviewNote: note,
              updatedAt: now,
            })
            .where(stillOpen),
          auditStatement(
            ddb,
            actor,
            'switchRequests.review',
            'slot_switch_requests',
            reqId,
            summary,
            {
              requestedSlotId: entry.targetSlotId,
              targetSlotId: newSlot.id,
              overridden: newSlot.id !== entry.targetSlotId,
            },
            { guard: approvedInThisBatch(reqId, actor.id, now) },
          ),
          ddb
            .update(schema.bookings)
            .set({ status: 'RESCHEDULED', cancelReason: 'Slot switch approved', updatedAt: now })
            .where(eq(schema.bookings.id, booking.id)),
          // The old booking moved: swaps asked of it expire (this request is already APPROVED above).
          ...closeOpenRequestsStmts(ddb, booking.id, now),
          ddb.insert(schema.bookings).values({
            id: newBookingId,
            slotId: newSlot.id,
            candidateId: booking.candidateId,
            status: 'CONFIRMED',
            attendance: 'PENDING',
            topicNote: booking.topicNote ?? '',
            cancelReason: '',
            calendarSyncStatus: 'PENDING',
            rescheduledFromId: booking.id,
            idempotencyKey: idemKey,
            createdAt: now,
            updatedAt: now,
          }),
        ]);
      } catch (err) {
        const text =
          err instanceof Error ? `${err.message} ${String((err as { cause?: unknown }).cause ?? '')}` : String(err);
        // The batch rolled back. A request that is no longer open lost a race to a withdrawal or
        // another review, whatever trigger happened to fire.
        const current = await ddb
          .select({ status: schema.slotSwitchRequests.status })
          .from(schema.slotSwitchRequests)
          .where(eq(schema.slotSwitchRequests.id, reqId))
          .get();
        if (!current || !OPEN_SWITCH_STATUSES.includes(current.status) || isApprovalGuardFailure(text)) {
          throw new AppError('CONFLICT', ALREADY_ANSWERED_MESSAGE);
        }
        if (/BOOKING_NOT_CONFIRMED|UNIQUE constraint failed: bookings\.idempotency_key/.test(text)) {
          throw new AppError(
            'CONFLICT',
            'The original booking is no longer confirmed, or this request was already reviewed.',
          );
        }
        if (/SLOT_FULL/.test(text)) throw new AppError('SLOT_FULL', 'Target slot is unavailable.');
        throw err;
      }

      const candidateEmail = await getUserEmail(ddb, booking.candidateId);
      if (candidateEmail) {
        await enqueueNotifications(
          ddb,
          notificationsForBooking(candidateEmail, newBookingId, 'booking.rescheduled', 'CONFIRMED'),
        );
      }
      // The new booking starts unassigned, so the old booking's interviewer is released from it...
      await enqueueNotifications(ddb, await interviewerReleaseItems(ddb, booking.interviewerId, booking.id));
      // ...and a free interviewer is assigned to the new time (or it is left for an admin).
      await autoAssignInterviewer(ddb, newBookingId);
    } else {
      const res = await ddb
        .update(schema.slotSwitchRequests)
        .set({ status: 'REJECTED', reviewedBy: actor.id, reviewNote: note, updatedAt: now })
        .where(stillOpen)
        .run();
      if (!res.meta?.changes) throw new AppError('CONFLICT', ALREADY_ANSWERED_MESSAGE);
      const requesterEmail = await getUserEmail(ddb, entry.requesterId);
      if (requesterEmail) {
        await enqueueNotifications(ddb, [
          { channel: 'EMAIL', template: 'switch.rejected', entityId: reqId, email: requesterEmail },
        ]);
      }
      await appendAudit(
        ddb,
        actor,
        'switchRequests.review',
        'slot_switch_requests',
        reqId,
        `REJECTED${note ? ': ' + note : ''}`,
      );
    }

    // The admin client expects the reviewed SlotSwitchRequestDTO (contract.ts reviewSwitchRequest).
    const reviewed = await adminSwitchRequestQuery(ddb).where(eq(schema.slotSwitchRequests.id, reqId)).get();
    return ok(c, toAdminSwitchRequestDTO(reviewed!));
  });

  return app;
}
