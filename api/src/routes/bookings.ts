import { Hono } from 'hono';
import { and, count, desc, eq, gt, inArray, max } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { BatchItem } from 'drizzle-orm/batch';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { generateId } from '../lib/crypto';
import { sanitize } from '../lib/validate';
import { ok, okPage } from '../lib/response';
import { afterCondition, MAX_PAGE_SIZE, readPage, toPage, type SortKey } from '../lib/pagination';
import { appendAudit, auditStatement } from '../db/audit';
import { authorize, isAdmin } from '../middleware/rbac';
import { loadSettings, parseSettings, settingsQuery } from '../services/settings';
import { autoAssignInterviewer } from '../services/auto-assign';
import { notificationStatements, notificationsForBooking, releaseItemsFor } from '../services/notifications';
import { getDb, type DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

type BookingRow = typeof schema.bookings.$inferSelect;
type SlotRow = typeof schema.interviewSlots.$inferSelect;
type WaitlistRow = typeof schema.waitlists.$inferSelect;
type SwitchRequestRow = typeof schema.slotSwitchRequests.$inferSelect;
type SlotSummary = Pick<SlotRow, 'dateIst' | 'startUtc' | 'endUtc' | 'durationMin' | 'label'>;
type Identity = { candidateName: string | null; candidateEmail: string | null; interviewerName: string | null };
type BatchStmts = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]];
type BookingWithSlot = { b: BookingRow; s: SlotSummary | null };

const slots = schema.interviewSlots;
const candidateUser = alias(schema.users, 'cu');
const interviewerUser = alias(schema.users, 'iu');
const currentSlot = alias(schema.interviewSlots, 'cs');
const targetSlot = alias(schema.interviewSlots, 'ts');

/** Admin booking list order; ids break ties so keyset pages never skip or repeat a row. */
const BOOKING_ORDER: SortKey[] = [
  { column: schema.bookings.createdAt, dir: 'desc' },
  { column: schema.bookings.id, dir: 'desc' },
];

export const slotSummaryFields = {
  dateIst: slots.dateIst,
  startUtc: slots.startUtc,
  endUtc: slots.endUtc,
  durationMin: slots.durationMin,
  label: slots.label,
};

export function toBookingDTO(b: BookingRow, slot: SlotSummary | null, withIdentity: boolean, ident?: Identity | null) {
  const dto: Record<string, unknown> = {
    id: b.id,
    slotId: b.slotId,
    slotDateIst: slot?.dateIst ?? '',
    slotStartUtc: slot?.startUtc ?? '',
    slotEndUtc: slot?.endUtc ?? '',
    slotDurationMin: slot ? Number(slot.durationMin) : 60,
    slotLabel: slot?.label ?? '',
    candidateId: b.candidateId,
    status: b.status,
    attendance: b.attendance ?? 'PENDING',
    topicNote: b.topicNote ?? '',
    cancelReason: b.cancelReason ?? '',
    calendarSyncStatus: b.calendarSyncStatus ?? 'NOT_STARTED',
    rescheduledFromId: b.rescheduledFromId || null,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
  if (withIdentity) {
    dto.interviewerId = b.interviewerId || null;
    dto.candidateName = ident?.candidateName ?? '';
    dto.candidateEmail = ident?.candidateEmail ?? '';
    dto.interviewerName = ident?.interviewerName ?? null;
  }
  return dto;
}

async function getSlot(db: DrizzleDb, slotId: string) {
  const slot = await db.select().from(slots).where(eq(slots.id, slotId)).get();
  if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');
  return slot;
}

/** The checks a slot must pass before anyone books it (slot as read by the caller). */
function checkBookableSlot(slot: SlotRow | undefined) {
  if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');
  if (
    slot.slotType === 'BREAK' ||
    slot.status !== 'OPEN' ||
    Number(slot.bookedCount ?? 0) >= Number(slot.capacity ?? 0)
  ) {
    throw new AppError('SLOT_FULL', 'This slot is unavailable for booking.');
  }
  if (new Date(slot.startUtc).getTime() <= Date.now()) {
    throw new AppError('CUTOFF_PASSED', 'This slot has already started.');
  }
  return slot;
}

const slotByIdQuery = (db: DrizzleDb, slotId: string) => db.select().from(slots).where(eq(slots.id, slotId)).limit(1);

const bookingByKeyQuery = (db: DrizzleDb, idemKey: string) =>
  db.select().from(schema.bookings).where(eq(schema.bookings.idempotencyKey, idemKey)).limit(1);

function activeBookingCountQuery(db: DrizzleDb, candidateId: string) {
  const now = new Date().toISOString();
  return db
    .select({ cnt: count() })
    .from(schema.bookings)
    .innerJoin(slots, eq(schema.bookings.slotId, slots.id))
    .where(
      and(eq(schema.bookings.candidateId, candidateId), eq(schema.bookings.status, 'CONFIRMED'), gt(slots.endUtc, now)),
    );
}

/**
 * A booking with its slot summary. No two selected columns share a name, so it is safe inside a
 * D1 batch (batch rows come back as objects keyed by column name).
 */
const bookingWithSlotQuery = (db: DrizzleDb, bookingId: string) =>
  db
    .select({ b: schema.bookings, s: slotSummaryFields })
    .from(schema.bookings)
    .leftJoin(slots, eq(schema.bookings.slotId, slots.id))
    .where(eq(schema.bookings.id, bookingId));

/** A booking, its slot and the e-mail addresses its notifications go to, in one query. */
function bookingContext(db: DrizzleDb, bookingId: string) {
  return db
    .select({
      b: schema.bookings,
      slot: slots,
      candidateEmail: candidateUser.email,
      interviewerEmail: interviewerUser.email,
    })
    .from(schema.bookings)
    .leftJoin(slots, eq(schema.bookings.slotId, slots.id))
    .leftJoin(candidateUser, eq(schema.bookings.candidateId, candidateUser.id))
    .leftJoin(interviewerUser, eq(schema.bookings.interviewerId, interviewerUser.id))
    .where(eq(schema.bookings.id, bookingId))
    .get();
}

/** Text of a D1/Drizzle error, including the wrapped driver error. */
function dbErrorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return `${err.message} ${String((err as { cause?: unknown }).cause ?? '')}`;
}

/**
 * Run a batch that closes a booking. If another request closed it first, the
 * trg_bookings_close_requires_confirmed trigger (migration 0004) aborts the whole batch.
 */
async function runClosingBatch(db: DrizzleDb, stmts: BatchStmts, message: string) {
  try {
    return await db.batch(stmts);
  } catch (err) {
    if (/BOOKING_NOT_CONFIRMED/.test(dbErrorText(err))) throw new AppError('CONFLICT', message);
    throw err;
  }
}

function isIdempotencyViolation(err: unknown): boolean {
  return /UNIQUE constraint failed: bookings\.idempotency_key|idx_bookings_idempotency/.test(dbErrorText(err));
}

/** The unique index on idempotency_key is mapped to 409 here (not in the global handler). */
function idempotencyConflictOr(err: unknown): unknown {
  return isIdempotencyViolation(err)
    ? new AppError('CONFLICT', 'This request key was already used. Refresh and try again.')
    : err;
}

/**
 * Look up an earlier booking made with this idempotency key. Keys are only honoured for the
 * candidate who created them; anyone else reusing a key gets 409 instead of that booking.
 */
async function findReplay(db: DrizzleDb, idemKey: string, candidateId: string) {
  return replayOf(db, await bookingByKeyQuery(db, idemKey).get(), candidateId);
}

async function replayOf(db: DrizzleDb, existing: BookingRow | undefined, candidateId: string) {
  if (!existing) return null;
  if (existing.candidateId !== candidateId) {
    throw new AppError('CONFLICT', 'This request key was already used. Refresh and try again.');
  }
  return toBookingDTO(existing, await getSlot(db, existing.slotId), false);
}

/**
 * Runs automatic interviewer assignment for a booking that was just created and returns the row with
 * the interviewer filled in when one was assigned (unchanged otherwise). Never throws.
 * Rule and details: api/src/services/auto-assign.ts.
 */
async function withAutoAssignedInterviewer(db: DrizzleDb, row: BookingRow): Promise<BookingRow> {
  const result = await autoAssignInterviewer(db, row.id);
  return result.assigned ? { ...row, interviewerId: result.interviewerId } : row;
}

/** Statements that confirm a new booking; must be executed inside a single batch. */
function confirmBookingStatements(
  db: DrizzleDb,
  candidateId: string,
  slot: SlotRow,
  opts: { topicNote: string; idempotencyKey: string; rescheduledFromId?: string },
) {
  const bookingId = generateId('bkg');
  const now = new Date().toISOString();

  // booked_count / FULL status are maintained by triggers on bookings (migration 0004).
  const stmts: BatchStmts = [
    db.insert(schema.bookings).values({
      id: bookingId,
      slotId: slot.id,
      candidateId,
      status: 'CONFIRMED',
      attendance: 'PENDING',
      topicNote: opts.topicNote,
      cancelReason: '',
      calendarSyncStatus: 'PENDING',
      rescheduledFromId: opts.rescheduledFromId || null,
      idempotencyKey: opts.idempotencyKey,
      createdAt: now,
      updatedAt: now,
    }),
    db
      .update(schema.waitlists)
      .set({ status: 'CONVERTED', updatedAt: now })
      .where(
        and(
          eq(schema.waitlists.candidateId, candidateId),
          eq(schema.waitlists.targetDateIst, slot.dateIst),
          inArray(schema.waitlists.status, ['WAITING', 'OFFERED']),
        ),
      ),
  ];
  return { bookingId, slotId: slot.id, stmts };
}

/** Statements that close an existing booking; must be executed inside a single batch. */
function closeBookingStatements(
  db: DrizzleDb,
  booking: BookingRow,
  status: 'CANCELLED' | 'RESCHEDULED',
  reason: string,
): BatchStmts {
  const now = new Date().toISOString();

  // Releasing the seat is done by a trigger on the status change (migration 0004); closing a
  // booking that is no longer CONFIRMED aborts the batch with BOOKING_NOT_CONFIRMED.
  return [
    db
      .update(schema.bookings)
      .set({ status, cancelReason: reason, updatedAt: now })
      .where(eq(schema.bookings.id, booking.id)),
    db
      .update(schema.slotSwitchRequests)
      .set({ status: 'CANCELLED', updatedAt: now })
      .where(
        and(
          eq(schema.slotSwitchRequests.requesterBookingId, booking.id),
          inArray(schema.slotSwitchRequests.status, ['PENDING', 'COUNTERPARTY_ACCEPTED']),
        ),
      ),
  ];
}

function waitlistQuery(db: DrizzleDb) {
  return db
    .select({ w: schema.waitlists, slotDateIst: slots.dateIst, slotLabel: slots.label })
    .from(schema.waitlists)
    .leftJoin(slots, eq(schema.waitlists.preferredSlotId, slots.id));
}

function switchRequestQuery(db: DrizzleDb) {
  return db
    .select({
      r: schema.slotSwitchRequests,
      currentDate: currentSlot.dateIst,
      currentLabel: currentSlot.label,
      targetDate: targetSlot.dateIst,
      targetLabel: targetSlot.label,
    })
    .from(schema.slotSwitchRequests)
    .leftJoin(schema.bookings, eq(schema.slotSwitchRequests.requesterBookingId, schema.bookings.id))
    .leftJoin(currentSlot, eq(schema.bookings.slotId, currentSlot.id))
    .leftJoin(targetSlot, eq(schema.slotSwitchRequests.targetSlotId, targetSlot.id));
}

export function bookingsRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/mine', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const rows = await ddb
      .select({ b: schema.bookings, s: slotSummaryFields })
      .from(schema.bookings)
      .leftJoin(slots, eq(schema.bookings.slotId, slots.id))
      .where(eq(schema.bookings.candidateId, actor.id))
      .orderBy(desc(schema.bookings.createdAt))
      .all();
    return ok(
      c,
      rows.map((r) => toBookingDTO(r.b, r.s, false)),
    );
  });

  app.get('/results', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const e = schema.evaluations;
    const rows = await ddb
      .select({
        id: e.id,
        bookingId: e.bookingId,
        criteriaScores: e.criteriaScores,
        overallScore: e.overallScore,
        outcome: e.outcome,
        candidateFeedback: e.candidateFeedback,
        publishedAt: e.publishedAt,
        updatedAt: e.updatedAt,
        slotDateIst: slots.dateIst,
        slotLabel: slots.label,
      })
      .from(e)
      .innerJoin(schema.bookings, eq(e.bookingId, schema.bookings.id))
      .leftJoin(slots, eq(schema.bookings.slotId, slots.id))
      .where(and(eq(schema.bookings.candidateId, actor.id), eq(e.isPublished, true)))
      .all();
    return ok(
      c,
      rows.map((r) => ({
        id: r.id,
        bookingId: r.bookingId,
        slotDateIst: r.slotDateIst ?? '',
        slotLabel: r.slotLabel ?? '',
        criteriaScores: JSON.parse(r.criteriaScores || '[]'),
        overallScore: Number(r.overallScore ?? 0),
        outcome: r.outcome,
        candidateFeedback: r.candidateFeedback ?? '',
        publishedAt: r.publishedAt ?? r.updatedAt,
      })),
    );
  });

  app.get('/waitlist', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const rows = await waitlistQuery(ddb)
      .where(eq(schema.waitlists.candidateId, actor.id))
      .orderBy(desc(schema.waitlists.createdAt))
      .all();
    return ok(c, rows.map(toWaitlistDTO));
  });

  app.post('/waitlist', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'waitlist.join_self');
    const ddb = getDb(c.env.DB);
    const body = await readJsonObject(c);
    const date = String(body.targetDateIst ?? '');

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + 'T00:00:00Z').getUTCDay() !== 6) {
      throw new AppError('VALIDATION_ERROR', 'Waiting lists are only available for Saturdays.');
    }

    const activeStatuses = inArray(schema.waitlists.status, ['WAITING', 'OFFERED']);
    const existing = await ddb
      .select({ id: schema.waitlists.id })
      .from(schema.waitlists)
      .where(and(eq(schema.waitlists.candidateId, actor.id), eq(schema.waitlists.targetDateIst, date), activeStatuses))
      .get();
    if (existing) throw new AppError('CONFLICT', 'You are already on the waiting list for this Saturday.');

    // An unknown id used to hit the foreign key on insert and come back as a 500.
    const preferredSlotId = sanitize(body.preferredSlotId, 40) || null;
    if (preferredSlotId) {
      const preferred = await ddb
        .select({ dateIst: slots.dateIst, slotType: slots.slotType })
        .from(slots)
        .where(eq(slots.id, preferredSlotId))
        .get();
      if (!preferred || preferred.slotType !== 'INTERVIEW' || preferred.dateIst !== date) {
        throw new AppError('VALIDATION_ERROR', 'The preferred slot must be an interview slot on that Saturday.');
      }
    }

    const maxPos = await ddb
      .select({ maxPos: max(schema.waitlists.position) })
      .from(schema.waitlists)
      .where(and(eq(schema.waitlists.targetDateIst, date), activeStatuses))
      .get();

    const id = generateId('wtl');
    const now = new Date().toISOString();
    await ddb
      .insert(schema.waitlists)
      .values({
        id,
        candidateId: actor.id,
        targetDateIst: date,
        preferredSlotId,
        status: 'WAITING',
        position: (maxPos?.maxPos ?? 0) + 1,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    await appendAudit(ddb, actor, 'waitlist.join', 'waitlists', id, `Joined waitlist for ${date}`);
    const created = await waitlistQuery(ddb).where(eq(schema.waitlists.id, id)).get();
    return ok(c, toWaitlistDTO(created!), 201);
  });

  app.delete('/waitlist/:id', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const waitlistId = c.req.param('id');

    const entry = await ddb.select().from(schema.waitlists).where(eq(schema.waitlists.id, waitlistId)).get();
    if (!entry) throw new AppError('NOT_FOUND', 'Waitlist entry not found.');
    if (!isAdmin(actor.role) && entry.candidateId !== actor.id)
      throw new AppError('FORBIDDEN', 'You can only leave your own waitlist entry.');

    const status = resolveWaitlistStatus(entry);
    if (status !== 'WAITING' && status !== 'OFFERED')
      throw new AppError('CONFLICT', 'This waitlist entry is already closed.');

    const now = new Date().toISOString();
    await ddb
      .update(schema.waitlists)
      .set({ status: 'CANCELLED', updatedAt: now })
      .where(eq(schema.waitlists.id, waitlistId))
      .run();
    await appendAudit(
      ddb,
      actor,
      'waitlist.leave',
      'waitlists',
      waitlistId,
      `Left waitlist for ${entry.targetDateIst}`,
    );

    const updated = await waitlistQuery(ddb).where(eq(schema.waitlists.id, waitlistId)).get();
    return ok(c, toWaitlistDTO(updated!));
  });

  app.get('/switch-requests', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const rows = await switchRequestQuery(ddb)
      .where(eq(schema.slotSwitchRequests.requesterId, actor.id))
      .orderBy(desc(schema.slotSwitchRequests.createdAt))
      .all();
    return ok(c, rows.map(toSwitchRequestDTO));
  });

  app.post('/switch-requests', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'switch_requests.create');
    const ddb = getDb(c.env.DB);
    const body = await readJsonObject(c);
    const reason = sanitize(body.reason, 300);
    if (reason.length < 3) throw new AppError('VALIDATION_ERROR', 'Provide a brief reason for the switch request.');

    const booking = await ddb
      .select()
      .from(schema.bookings)
      .where(
        and(eq(schema.bookings.id, String(body.requesterBookingId ?? '')), eq(schema.bookings.candidateId, actor.id)),
      )
      .get();
    if (!booking) throw new AppError('FORBIDDEN', 'You can only request a switch for your own confirmed booking.');
    if (booking.status !== 'CONFIRMED')
      throw new AppError('CONFLICT', 'Only confirmed bookings are eligible for slot switching.');

    const target = await ddb
      .select()
      .from(slots)
      .where(eq(slots.id, String(body.targetSlotId ?? '')))
      .get();
    if (!target || target.slotType === 'BREAK' || target.id === booking.slotId) {
      throw new AppError('VALIDATION_ERROR', 'Select a valid different interview slot.');
    }

    const pendingSwitch = await ddb
      .select({ id: schema.slotSwitchRequests.id })
      .from(schema.slotSwitchRequests)
      .where(
        and(
          eq(schema.slotSwitchRequests.requesterBookingId, booking.id),
          inArray(schema.slotSwitchRequests.status, ['PENDING', 'COUNTERPARTY_ACCEPTED']),
        ),
      )
      .get();
    if (pendingSwitch) throw new AppError('CONFLICT', 'You already have a pending switch request for this booking.');

    const id = generateId('swr');
    const now = new Date().toISOString();
    await ddb
      .insert(schema.slotSwitchRequests)
      .values({
        id,
        requesterBookingId: booking.id,
        requesterId: actor.id,
        targetSlotId: target.id,
        reason,
        status: 'PENDING',
        reviewNote: '',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    await appendAudit(
      ddb,
      actor,
      'switchRequests.create',
      'slot_switch_requests',
      id,
      `Requested switch to ${target.label}`,
    );

    const created = await switchRequestQuery(ddb).where(eq(schema.slotSwitchRequests.id, id)).get();
    return ok(c, toSwitchRequestDTO(created!), 201);
  });

  app.delete('/switch-requests/:id', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const reqId = c.req.param('id');

    const entry = await ddb
      .select()
      .from(schema.slotSwitchRequests)
      .where(eq(schema.slotSwitchRequests.id, reqId))
      .get();
    if (!entry) throw new AppError('NOT_FOUND', 'Switch request not found.');
    if (!isAdmin(actor.role) && entry.requesterId !== actor.id)
      throw new AppError('FORBIDDEN', 'You can only cancel your own switch request.');
    if (entry.status !== 'PENDING' && entry.status !== 'COUNTERPARTY_ACCEPTED')
      throw new AppError('CONFLICT', 'This switch request is already resolved.');

    const now = new Date().toISOString();
    await ddb
      .update(schema.slotSwitchRequests)
      .set({ status: 'CANCELLED', updatedAt: now })
      .where(eq(schema.slotSwitchRequests.id, reqId))
      .run();
    await appendAudit(ddb, actor, 'switchRequests.cancel', 'slot_switch_requests', reqId, 'Cancelled switch request');

    const updated = await switchRequestQuery(ddb).where(eq(schema.slotSwitchRequests.id, reqId)).get();
    return ok(c, toSwitchRequestDTO(updated!));
  });

  app.get('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.manage_all');
    const ddb = getDb(c.env.DB);
    const dateIst = c.req.query('dateIst') || '';
    // The admin pages load every booking and filter client-side, so the default page is the maximum.
    const page = readPage(c, BOOKING_ORDER, MAX_PAGE_SIZE);

    const rows = await ddb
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
      .where(and(dateIst ? eq(slots.dateIst, dateIst) : undefined, afterCondition(BOOKING_ORDER, page.after)))
      .orderBy(desc(schema.bookings.createdAt), desc(schema.bookings.id))
      .limit(page.limit + 1)
      .all();
    const { items, nextCursor } = toPage(rows, page, (r) => [r.b.createdAt, r.b.id]);
    return okPage(c, { items: items.map((r) => toBookingDTO(r.b, r.s, true, r)), nextCursor });
  });

  app.post('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.book_self');
    const ddb = getDb(c.env.DB);
    const body = await readJsonObject(c);
    const idemKey = sanitize(body.idempotencyKey, 80);
    if (!idemKey) throw new AppError('VALIDATION_ERROR', 'Missing idempotency key.');

    // Every read the checks below need, in one D1 round trip. Checked in the same order as before.
    const [settingsRows, replayRows, activeRows, slotRows] = await ddb.batch([
      settingsQuery(ddb),
      bookingByKeyQuery(ddb, idemKey),
      activeBookingCountQuery(ddb, actor.id),
      slotByIdQuery(ddb, String(body.slotId ?? '')),
    ]);
    const settings = parseSettings(settingsRows);
    if (!settings.bookingsOpen && actor.role === 'CANDIDATE') {
      throw new AppError('FORBIDDEN', 'Bookings are currently closed by administrators.');
    }

    const replayed = await replayOf(ddb, replayRows[0], actor.id);
    if (replayed) return ok(c, replayed);

    if ((activeRows[0]?.cnt ?? 0) >= settings.maxActiveBookingsPerCandidate) {
      throw new AppError('DUPLICATE_BOOKING', 'You already have an active booking. Cancel or reschedule it first.');
    }

    const slot = checkBookableSlot(slotRows[0]);
    if (Date.now() > new Date(slot.bookingDeadlineUtc).getTime()) {
      throw new AppError('CUTOFF_PASSED', 'The booking deadline for this slot has passed.');
    }

    const result = confirmBookingStatements(ddb, actor.id, slot, {
      topicNote: sanitize(body.topicNote, 300),
      idempotencyKey: idemKey,
    });
    // Booking, its notifications (the session user is the candidate) and the audit entry commit
    // together in one round trip; the last statement reads the new booking back.
    let created: BookingWithSlot[];
    try {
      const results = await ddb.batch([
        ...result.stmts,
        ...notificationStatements(
          ddb,
          notificationsForBooking(actor.email, result.bookingId, 'booking.confirmed', 'CONFIRMED'),
        ),
        auditStatement(
          ddb,
          actor,
          'bookings.create',
          'bookings',
          result.bookingId,
          `Booked ${slot.dateIst} ${slot.label}`,
          {
            slotId: slot.id,
          },
        ),
        bookingWithSlotQuery(ddb, result.bookingId),
      ]);
      created = results[results.length - 1] as BookingWithSlot[];
    } catch (err) {
      // A concurrent request with the same key won the race: replay its booking (409 if not ours).
      const replay = await findReplay(ddb, idemKey, actor.id);
      if (replay) return ok(c, replay);
      throw idempotencyConflictOr(err);
    }

    // Give the new booking a free interviewer straight away (left blank for an admin if nobody is free).
    const booked = await withAutoAssignedInterviewer(ddb, created[0]!.b);
    return ok(c, toBookingDTO(booked, created[0]!.s, false), 201);
  });

  app.delete('/:id', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const bookingId = c.req.param('id');
    const body = await readJsonObject(c);
    const reason = sanitize(body.reason, 300);
    if (reason.length < 3)
      throw new AppError('VALIDATION_ERROR', 'Please provide a cancellation reason (at least 3 characters).');

    const admin = isAdmin(actor.role);
    // Booking, slot and recipients in one query; settings in parallel (only candidates need them).
    const [ctx, settings] = await Promise.all([bookingContext(ddb, bookingId), admin ? null : loadSettings(ddb)]);
    if (!ctx) throw new AppError('NOT_FOUND', 'Booking not found.');
    const { b: booking, slot } = ctx;
    if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');

    if (!admin && booking.candidateId !== actor.id)
      throw new AppError('FORBIDDEN', 'You can only cancel your own booking.');
    if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'Only confirmed bookings can be cancelled.');

    if (settings) {
      const cutoffMs = new Date(slot.startUtc).getTime() - settings.cancelCutoffHours * 3600_000;
      if (Date.now() > cutoffMs)
        throw new AppError('CUTOFF_PASSED', 'Cancellation cutoff has passed. Contact an administrator.');
    }

    // Close, notifications and audit commit together; the last statement reads the booking back.
    const stmts = [
      ...closeBookingStatements(ddb, booking, 'CANCELLED', reason),
      ...notificationStatements(ddb, [
        ...notificationsForBooking(ctx.candidateEmail || '', bookingId, 'booking.cancelled', 'CANCELLED'),
        ...releaseItemsFor(booking.interviewerId && ctx.interviewerEmail, bookingId),
      ]),
      auditStatement(ddb, actor, 'bookings.cancel', 'bookings', bookingId, `Cancelled booking: ${reason}`),
      ddb.select().from(schema.bookings).where(eq(schema.bookings.id, bookingId)),
    ] as const;
    const results = await runClosingBatch(
      ddb,
      stmts as unknown as BatchStmts,
      'This booking was already cancelled or changed.',
    );
    const updated = (results[results.length - 1] as BookingRow[])[0]!;
    return ok(c, toBookingDTO(updated, slot, admin));
  });

  app.post('/:id/reschedule', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const bookingId = c.req.param('id');
    const body = await readJsonObject(c);
    const reason = sanitize(body.reason, 300);
    if (reason.length < 3) throw new AppError('VALIDATION_ERROR', 'Please provide a reschedule reason.');
    const idemKey = sanitize(body.idempotencyKey, 80);
    if (!idemKey) throw new AppError('VALIDATION_ERROR', 'Missing idempotency key.');

    // All reads up front, concurrently: booking context, plus settings, the key and the new slot
    // in one batch. The checks below run in the same order as before.
    const [ctx, [settingsRows, replayRows, newSlotRows]] = await Promise.all([
      bookingContext(ddb, bookingId),
      ddb.batch([
        settingsQuery(ddb),
        bookingByKeyQuery(ddb, idemKey),
        slotByIdQuery(ddb, String(body.newSlotId ?? '')),
      ]),
    ]);
    if (!ctx) throw new AppError('NOT_FOUND', 'Booking not found.');
    const { b: booking, slot } = ctx;
    if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');

    const admin = isAdmin(actor.role);
    if (!admin && booking.candidateId !== actor.id)
      throw new AppError('FORBIDDEN', 'You can only reschedule your own booking.');

    const rescheduleReplay = async (existing: BookingRow | undefined) => {
      if (!existing) return null;
      if (existing.rescheduledFromId !== bookingId || existing.candidateId !== booking.candidateId) {
        throw new AppError(
          'CONFLICT',
          'This request key was already used for a different booking. Refresh and try again.',
        );
      }
      return toBookingDTO(existing, await getSlot(ddb, existing.slotId), admin);
    };
    const replayed = await rescheduleReplay(replayRows[0]);
    if (replayed) return ok(c, replayed);

    if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'Only confirmed bookings can be rescheduled.');

    const settings = parseSettings(settingsRows);
    if (!settings.bookingsOpen && !admin) throw new AppError('FORBIDDEN', 'Bookings are currently closed.');
    if (!admin) {
      const cutoffMs = new Date(slot.startUtc).getTime() - settings.cancelCutoffHours * 3600_000;
      if (Date.now() > cutoffMs) throw new AppError('CUTOFF_PASSED', 'Reschedule cutoff has passed.');
    }
    if (body.newSlotId === booking.slotId) throw new AppError('VALIDATION_ERROR', 'Choose a different available slot.');

    const newSlot = checkBookableSlot(newSlotRows[0]);
    if (Date.now() > new Date(newSlot.bookingDeadlineUtc).getTime()) {
      throw new AppError('CUTOFF_PASSED', 'The booking deadline for the new slot has passed.');
    }

    // Close the old booking, confirm the new one, queue notifications and audit: one atomic batch.
    const result = confirmBookingStatements(ddb, booking.candidateId, newSlot, {
      topicNote: booking.topicNote || '',
      idempotencyKey: idemKey,
      rescheduledFromId: bookingId,
    });
    let moved: BookingWithSlot[];
    try {
      const results = await ddb.batch([
        ...closeBookingStatements(ddb, booking, 'RESCHEDULED', reason),
        ...result.stmts,
        ...notificationStatements(ddb, [
          ...notificationsForBooking(ctx.candidateEmail || '', result.bookingId, 'booking.rescheduled', 'CONFIRMED'),
          // The new booking starts unassigned (auto-assignment below may pick someone), so the old
          // booking's interviewer is released from this interview.
          ...releaseItemsFor(booking.interviewerId && ctx.interviewerEmail, bookingId),
        ]),
        auditStatement(
          ddb,
          actor,
          'bookings.reschedule',
          'bookings',
          result.bookingId,
          `Rescheduled from ${bookingId}`,
          {
            newSlotId: newSlot.id,
          },
        ),
        bookingWithSlotQuery(ddb, result.bookingId),
      ]);
      moved = results[results.length - 1] as BookingWithSlot[];
    } catch (err) {
      // Lost a race: a retry with the same key already rescheduled it, or the booking was closed.
      const replay = await rescheduleReplay(await bookingByKeyQuery(ddb, idemKey).get());
      if (replay) return ok(c, replay);
      if (/BOOKING_NOT_CONFIRMED/.test(dbErrorText(err))) {
        throw new AppError('CONFLICT', 'This booking was already cancelled or changed.');
      }
      throw idempotencyConflictOr(err);
    }

    // The new time needs an interviewer too: assign a free one now, or leave it for an admin.
    const movedRow = await withAutoAssignedInterviewer(ddb, moved[0]!.b);
    return ok(c, toBookingDTO(movedRow, moved[0]!.s, admin));
  });

  return app;
}

function resolveWaitlistStatus(w: Pick<WaitlistRow, 'status' | 'offerExpiresAt'>): string {
  if (w.status === 'OFFERED' && w.offerExpiresAt && new Date(w.offerExpiresAt).getTime() < Date.now()) {
    return 'EXPIRED';
  }
  return w.status;
}

function toWaitlistDTO(row: { w: WaitlistRow; slotDateIst: string | null; slotLabel: string | null }) {
  const w = row.w;
  return {
    id: w.id,
    candidateId: w.candidateId,
    targetDateIst: w.targetDateIst,
    preferredSlotId: w.preferredSlotId || null,
    preferredSlotLabel: row.slotDateIst ? `${row.slotDateIst} · ${row.slotLabel}` : null,
    status: resolveWaitlistStatus(w),
    position: Number(w.position),
    offerExpiresAt: w.offerExpiresAt || null,
    createdAt: w.createdAt,
  };
}

function toSwitchRequestDTO(row: {
  r: SwitchRequestRow;
  currentDate: string | null;
  currentLabel: string | null;
  targetDate: string | null;
  targetLabel: string | null;
}) {
  const r = row.r;
  return {
    id: r.id,
    requesterBookingId: r.requesterBookingId,
    requesterId: r.requesterId,
    currentSlotLabel: row.currentDate ? `${row.currentDate} · ${row.currentLabel}` : '',
    targetSlotId: r.targetSlotId || null,
    targetSlotLabel: row.targetDate ? `${row.targetDate} · ${row.targetLabel}` : null,
    reason: r.reason || '',
    status: r.status,
    reviewNote: r.reviewNote || '',
    createdAt: r.createdAt,
  };
}
