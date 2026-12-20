import { Hono } from 'hono';
import { and, count, desc, eq, gt, inArray, max } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { BatchItem } from 'drizzle-orm/batch';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { generateId } from '../lib/crypto';
import { sanitize } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize, isAdmin } from '../middleware/rbac';
import { loadSettings } from '../services/settings';
import { enqueueNotifications, notificationsForBooking } from '../services/notifications';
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

const slots = schema.interviewSlots;
const candidateUser = alias(schema.users, 'cu');
const interviewerUser = alias(schema.users, 'iu');
const currentSlot = alias(schema.interviewSlots, 'cs');
const targetSlot = alias(schema.interviewSlots, 'ts');

const slotSummaryFields = {
  dateIst: slots.dateIst,
  startUtc: slots.startUtc,
  endUtc: slots.endUtc,
  durationMin: slots.durationMin,
  label: slots.label,
};

function toBookingDTO(b: BookingRow, slot: SlotSummary | null, withIdentity: boolean, ident?: Identity | null) {
  const dto: Record<string, unknown> = {
    id: b.id, slotId: b.slotId,
    slotDateIst: slot?.dateIst ?? '', slotStartUtc: slot?.startUtc ?? '', slotEndUtc: slot?.endUtc ?? '',
    slotDurationMin: slot ? Number(slot.durationMin) : 60, slotLabel: slot?.label ?? '',
    candidateId: b.candidateId, status: b.status,
    attendance: b.attendance ?? 'PENDING', topicNote: b.topicNote ?? '',
    cancelReason: b.cancelReason ?? '', calendarSyncStatus: b.calendarSyncStatus ?? 'NOT_STARTED',
    rescheduledFromId: b.rescheduledFromId || null,
    createdAt: b.createdAt, updatedAt: b.updatedAt,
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

async function requireBookableSlot(db: DrizzleDb, slotId: string) {
  const slot = await getSlot(db, slotId);
  if (slot.slotType === 'BREAK' || slot.status !== 'OPEN' || Number(slot.bookedCount ?? 0) >= Number(slot.capacity ?? 0)) {
    throw new AppError('SLOT_FULL', 'This slot is unavailable for booking.');
  }
  if (new Date(slot.startUtc).getTime() <= Date.now()) {
    throw new AppError('CUTOFF_PASSED', 'This slot has already started.');
  }
  return slot;
}

async function activeBookingCount(db: DrizzleDb, candidateId: string): Promise<number> {
  const now = new Date().toISOString();
  const result = await db.select({ cnt: count() }).from(schema.bookings)
    .innerJoin(slots, eq(schema.bookings.slotId, slots.id))
    .where(and(
      eq(schema.bookings.candidateId, candidateId),
      eq(schema.bookings.status, 'CONFIRMED'),
      gt(slots.endUtc, now),
    ))
    .get();
  return result?.cnt ?? 0;
}

async function getCandidateEmail(db: DrizzleDb, candidateId: string): Promise<string> {
  const user = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, candidateId)).get();
  return user?.email || '';
}

async function getBooking(db: DrizzleDb, bookingId: string) {
  return db.select().from(schema.bookings).where(eq(schema.bookings.id, bookingId)).get();
}

/** Statements that confirm a new booking; must be executed inside a single batch. */
function confirmBookingStatements(
  db: DrizzleDb, candidateId: string, slot: SlotRow,
  opts: { topicNote: string; idempotencyKey: string; rescheduledFromId?: string },
) {
  const bookingId = generateId('bkg');
  const now = new Date().toISOString();
  const newCount = Number(slot.bookedCount ?? 0) + 1;
  const newStatus = newCount >= Number(slot.capacity ?? 0) ? 'FULL' : 'OPEN';

  const stmts: BatchStmts = [
    db.update(slots)
      .set({ bookedCount: newCount, status: newStatus, updatedAt: now })
      .where(eq(slots.id, slot.id)),
    db.insert(schema.bookings).values({
      id: bookingId, slotId: slot.id, candidateId,
      status: 'CONFIRMED', attendance: 'PENDING',
      topicNote: opts.topicNote, cancelReason: '', calendarSyncStatus: 'PENDING',
      rescheduledFromId: opts.rescheduledFromId || null,
      idempotencyKey: opts.idempotencyKey,
      createdAt: now, updatedAt: now,
    }),
    db.update(schema.waitlists)
      .set({ status: 'CONVERTED', updatedAt: now })
      .where(and(
        eq(schema.waitlists.candidateId, candidateId),
        eq(schema.waitlists.targetDateIst, slot.dateIst),
        inArray(schema.waitlists.status, ['WAITING', 'OFFERED']),
      )),
  ];
  return { bookingId, slotId: slot.id, stmts };
}

/** Statements that close an existing booking; must be executed inside a single batch. */
function closeBookingStatements(
  db: DrizzleDb, booking: BookingRow, slot: SlotRow, status: 'CANCELLED' | 'RESCHEDULED', reason: string,
): BatchStmts {
  const now = new Date().toISOString();
  const newCount = Math.max(0, Number(slot.bookedCount ?? 0) - 1);
  const slotStatus = slot.status === 'FULL' && newCount < Number(slot.capacity ?? 0) ? 'OPEN' : slot.status;

  return [
    db.update(schema.bookings)
      .set({ status, cancelReason: reason, updatedAt: now })
      .where(eq(schema.bookings.id, booking.id)),
    db.update(slots)
      .set({ bookedCount: newCount, status: slotStatus, updatedAt: now })
      .where(eq(slots.id, slot.id)),
    db.update(schema.slotSwitchRequests)
      .set({ status: 'CANCELLED', updatedAt: now })
      .where(and(
        eq(schema.slotSwitchRequests.requesterBookingId, booking.id),
        inArray(schema.slotSwitchRequests.status, ['PENDING', 'COUNTERPARTY_ACCEPTED']),
      )),
  ];
}

function waitlistQuery(db: DrizzleDb) {
  return db.select({ w: schema.waitlists, slotDateIst: slots.dateIst, slotLabel: slots.label })
    .from(schema.waitlists)
    .leftJoin(slots, eq(schema.waitlists.preferredSlotId, slots.id));
}

function switchRequestQuery(db: DrizzleDb) {
  return db.select({
    r: schema.slotSwitchRequests,
    currentDate: currentSlot.dateIst, currentLabel: currentSlot.label,
    targetDate: targetSlot.dateIst, targetLabel: targetSlot.label,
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
    const rows = await ddb.select({ b: schema.bookings, s: slotSummaryFields })
      .from(schema.bookings)
      .leftJoin(slots, eq(schema.bookings.slotId, slots.id))
      .where(eq(schema.bookings.candidateId, actor.id))
      .orderBy(desc(schema.bookings.createdAt))
      .all();
    return ok(c, rows.map(r => toBookingDTO(r.b, r.s, false)));
  });

  app.get('/results', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const e = schema.evaluations;
    const rows = await ddb.select({
      id: e.id, bookingId: e.bookingId, criteriaScores: e.criteriaScores, overallScore: e.overallScore,
      outcome: e.outcome, candidateFeedback: e.candidateFeedback, publishedAt: e.publishedAt, updatedAt: e.updatedAt,
      slotDateIst: slots.dateIst, slotLabel: slots.label,
    })
      .from(e)
      .innerJoin(schema.bookings, eq(e.bookingId, schema.bookings.id))
      .leftJoin(slots, eq(schema.bookings.slotId, slots.id))
      .where(and(eq(schema.bookings.candidateId, actor.id), eq(e.isPublished, true)))
      .all();
    return ok(c, rows.map(r => ({
      id: r.id, bookingId: r.bookingId,
      slotDateIst: r.slotDateIst ?? '', slotLabel: r.slotLabel ?? '',
      criteriaScores: JSON.parse(r.criteriaScores || '[]'),
      overallScore: Number(r.overallScore ?? 0),
      outcome: r.outcome,
      candidateFeedback: r.candidateFeedback ?? '',
      publishedAt: r.publishedAt ?? r.updatedAt,
    })));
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
    const body = await c.req.json();
    const date = String(body.targetDateIst ?? '');

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + 'T00:00:00Z').getUTCDay() !== 6) {
      throw new AppError('VALIDATION_ERROR', 'Waiting lists are only available for Saturdays.');
    }

    const activeStatuses = inArray(schema.waitlists.status, ['WAITING', 'OFFERED']);
    const existing = await ddb.select({ id: schema.waitlists.id }).from(schema.waitlists)
      .where(and(eq(schema.waitlists.candidateId, actor.id), eq(schema.waitlists.targetDateIst, date), activeStatuses))
      .get();
    if (existing) throw new AppError('CONFLICT', 'You are already on the waiting list for this Saturday.');

    const maxPos = await ddb.select({ maxPos: max(schema.waitlists.position) }).from(schema.waitlists)
      .where(and(eq(schema.waitlists.targetDateIst, date), activeStatuses))
      .get();

    const id = generateId('wtl');
    const now = new Date().toISOString();
    await ddb.insert(schema.waitlists).values({
      id, candidateId: actor.id, targetDateIst: date,
      preferredSlotId: sanitize(body.preferredSlotId, 40) || null,
      status: 'WAITING', position: (maxPos?.maxPos ?? 0) + 1,
      createdAt: now, updatedAt: now,
    }).run();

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
    if (!isAdmin(actor.role) && entry.candidateId !== actor.id) throw new AppError('FORBIDDEN', 'You can only leave your own waitlist entry.');

    const status = resolveWaitlistStatus(entry);
    if (status !== 'WAITING' && status !== 'OFFERED') throw new AppError('CONFLICT', 'This waitlist entry is already closed.');

    const now = new Date().toISOString();
    await ddb.update(schema.waitlists).set({ status: 'CANCELLED', updatedAt: now }).where(eq(schema.waitlists.id, waitlistId)).run();
    await appendAudit(ddb, actor, 'waitlist.leave', 'waitlists', waitlistId, `Left waitlist for ${entry.targetDateIst}`);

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
    const body = await c.req.json();
    const reason = sanitize(body.reason, 300);
    if (reason.length < 3) throw new AppError('VALIDATION_ERROR', 'Provide a brief reason for the switch request.');

    const booking = await ddb.select().from(schema.bookings)
      .where(and(eq(schema.bookings.id, String(body.requesterBookingId ?? '')), eq(schema.bookings.candidateId, actor.id)))
      .get();
    if (!booking) throw new AppError('FORBIDDEN', 'You can only request a switch for your own confirmed booking.');
    if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'Only confirmed bookings are eligible for slot switching.');

    const target = await ddb.select().from(slots).where(eq(slots.id, String(body.targetSlotId ?? ''))).get();
    if (!target || target.slotType === 'BREAK' || target.id === booking.slotId) {
      throw new AppError('VALIDATION_ERROR', 'Select a valid different interview slot.');
    }

    const pendingSwitch = await ddb.select({ id: schema.slotSwitchRequests.id }).from(schema.slotSwitchRequests)
      .where(and(
        eq(schema.slotSwitchRequests.requesterBookingId, booking.id),
        inArray(schema.slotSwitchRequests.status, ['PENDING', 'COUNTERPARTY_ACCEPTED']),
      ))
      .get();
    if (pendingSwitch) throw new AppError('CONFLICT', 'You already have a pending switch request for this booking.');

    const id = generateId('swr');
    const now = new Date().toISOString();
    await ddb.insert(schema.slotSwitchRequests).values({
      id, requesterBookingId: booking.id, requesterId: actor.id, targetSlotId: target.id,
      reason, status: 'PENDING', reviewNote: '', createdAt: now, updatedAt: now,
    }).run();

    await appendAudit(ddb, actor, 'switchRequests.create', 'slot_switch_requests', id, `Requested switch to ${target.label}`);

    const created = await switchRequestQuery(ddb).where(eq(schema.slotSwitchRequests.id, id)).get();
    return ok(c, toSwitchRequestDTO(created!), 201);
  });

  app.delete('/switch-requests/:id', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const reqId = c.req.param('id');

    const entry = await ddb.select().from(schema.slotSwitchRequests).where(eq(schema.slotSwitchRequests.id, reqId)).get();
    if (!entry) throw new AppError('NOT_FOUND', 'Switch request not found.');
    if (!isAdmin(actor.role) && entry.requesterId !== actor.id) throw new AppError('FORBIDDEN', 'You can only cancel your own switch request.');
    if (entry.status !== 'PENDING' && entry.status !== 'COUNTERPARTY_ACCEPTED') throw new AppError('CONFLICT', 'This switch request is already resolved.');

    const now = new Date().toISOString();
    await ddb.update(schema.slotSwitchRequests).set({ status: 'CANCELLED', updatedAt: now })
      .where(eq(schema.slotSwitchRequests.id, reqId)).run();
    await appendAudit(ddb, actor, 'switchRequests.cancel', 'slot_switch_requests', reqId, 'Cancelled switch request');

    const updated = await switchRequestQuery(ddb).where(eq(schema.slotSwitchRequests.id, reqId)).get();
    return ok(c, toSwitchRequestDTO(updated!));
  });

  app.get('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.manage_all');
    const ddb = getDb(c.env.DB);
    const dateIst = c.req.query('dateIst') || '';

    const rows = await ddb.select({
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
      .where(dateIst ? eq(slots.dateIst, dateIst) : undefined)
      .orderBy(desc(schema.bookings.createdAt))
      .all();
    return ok(c, rows.map(r => toBookingDTO(r.b, r.s, true, r)));
  });

  app.post('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.book_self');
    const ddb = getDb(c.env.DB);
    const body = await c.req.json();
    const idemKey = sanitize(body.idempotencyKey, 80);
    if (!idemKey) throw new AppError('VALIDATION_ERROR', 'Missing idempotency key.');

    const settings = await loadSettings(ddb);
    if (!settings.bookingsOpen && actor.role === 'CANDIDATE') {
      throw new AppError('FORBIDDEN', 'Bookings are currently closed by administrators.');
    }

    const duplicate = await ddb.select().from(schema.bookings).where(eq(schema.bookings.idempotencyKey, idemKey)).get();
    if (duplicate) {
      const slot = await getSlot(ddb, duplicate.slotId);
      return ok(c, toBookingDTO(duplicate, slot, false));
    }

    if (await activeBookingCount(ddb, actor.id) >= settings.maxActiveBookingsPerCandidate) {
      throw new AppError('DUPLICATE_BOOKING', 'You already have an active booking. Cancel or reschedule it first.');
    }

    const slot = await requireBookableSlot(ddb, String(body.slotId ?? ''));
    if (Date.now() > new Date(slot.bookingDeadlineUtc).getTime()) {
      throw new AppError('CUTOFF_PASSED', 'The booking deadline for this slot has passed.');
    }

    const result = confirmBookingStatements(ddb, actor.id, slot, {
      topicNote: sanitize(body.topicNote, 300), idempotencyKey: idemKey,
    });
    await ddb.batch(result.stmts);

    const email = await getCandidateEmail(ddb, actor.id);
    await enqueueNotifications(ddb, notificationsForBooking(email, result.bookingId, 'booking.confirmed', 'CONFIRMED'));
    await appendAudit(ddb, actor, 'bookings.create', 'bookings', result.bookingId, `Booked ${slot.dateIst} ${slot.label}`, { slotId: slot.id });

    const booking = await getBooking(ddb, result.bookingId);
    const updatedSlot = await getSlot(ddb, result.slotId);
    return ok(c, toBookingDTO(booking!, updatedSlot, false), 201);
  });

  app.delete('/:id', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const bookingId = c.req.param('id');
    const body = await c.req.json();
    const reason = sanitize(body.reason, 300);
    if (reason.length < 3) throw new AppError('VALIDATION_ERROR', 'Please provide a cancellation reason (at least 3 characters).');

    const booking = await getBooking(ddb, bookingId);
    if (!booking) throw new AppError('NOT_FOUND', 'Booking not found.');
    const slot = await getSlot(ddb, booking.slotId);

    const admin = isAdmin(actor.role);
    if (!admin && booking.candidateId !== actor.id) throw new AppError('FORBIDDEN', 'You can only cancel your own booking.');
    if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'Only confirmed bookings can be cancelled.');

    if (!admin) {
      const settings = await loadSettings(ddb);
      const cutoffMs = new Date(slot.startUtc).getTime() - settings.cancelCutoffHours * 3600_000;
      if (Date.now() > cutoffMs) throw new AppError('CUTOFF_PASSED', 'Cancellation cutoff has passed. Contact an administrator.');
    }

    await ddb.batch(closeBookingStatements(ddb, booking, slot, 'CANCELLED', reason));

    const email = await getCandidateEmail(ddb, booking.candidateId);
    await enqueueNotifications(ddb, notificationsForBooking(email, bookingId, 'booking.cancelled', 'CANCELLED'));
    await appendAudit(ddb, actor, 'bookings.cancel', 'bookings', bookingId, `Cancelled booking: ${reason}`);

    const updated = await getBooking(ddb, bookingId);
    return ok(c, toBookingDTO(updated!, slot, admin));
  });

  app.post('/:id/reschedule', async (c) => {
    const actor = c.get('actor');
    const ddb = getDb(c.env.DB);
    const bookingId = c.req.param('id');
    const body = await c.req.json();
    const reason = sanitize(body.reason, 300);
    if (reason.length < 3) throw new AppError('VALIDATION_ERROR', 'Please provide a reschedule reason.');
    const idemKey = sanitize(body.idempotencyKey, 80);
    if (!idemKey) throw new AppError('VALIDATION_ERROR', 'Missing idempotency key.');

    const booking = await getBooking(ddb, bookingId);
    if (!booking) throw new AppError('NOT_FOUND', 'Booking not found.');
    const slot = await getSlot(ddb, booking.slotId);

    const admin = isAdmin(actor.role);
    if (!admin && booking.candidateId !== actor.id) throw new AppError('FORBIDDEN', 'You can only reschedule your own booking.');

    const existingReschedule = await ddb.select().from(schema.bookings)
      .where(and(eq(schema.bookings.rescheduledFromId, bookingId), eq(schema.bookings.idempotencyKey, idemKey)))
      .get();
    if (existingReschedule) {
      const newSlot = await getSlot(ddb, existingReschedule.slotId);
      return ok(c, toBookingDTO(existingReschedule, newSlot, admin));
    }

    if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'Only confirmed bookings can be rescheduled.');

    const settings = await loadSettings(ddb);
    if (!settings.bookingsOpen && !admin) throw new AppError('FORBIDDEN', 'Bookings are currently closed.');
    if (!admin) {
      const cutoffMs = new Date(slot.startUtc).getTime() - settings.cancelCutoffHours * 3600_000;
      if (Date.now() > cutoffMs) throw new AppError('CUTOFF_PASSED', 'Reschedule cutoff has passed.');
    }
    if (body.newSlotId === booking.slotId) throw new AppError('VALIDATION_ERROR', 'Choose a different available slot.');

    const newSlot = await requireBookableSlot(ddb, String(body.newSlotId ?? ''));
    if (Date.now() > new Date(newSlot.bookingDeadlineUtc).getTime()) {
      throw new AppError('CUTOFF_PASSED', 'The booking deadline for the new slot has passed.');
    }

    // Close the old booking and confirm the new one in a single atomic batch.
    const result = confirmBookingStatements(ddb, booking.candidateId, newSlot, {
      topicNote: booking.topicNote || '', idempotencyKey: idemKey, rescheduledFromId: bookingId,
    });
    await ddb.batch([...closeBookingStatements(ddb, booking, slot, 'RESCHEDULED', reason), ...result.stmts]);

    const email = await getCandidateEmail(ddb, booking.candidateId);
    await enqueueNotifications(ddb, notificationsForBooking(email, result.bookingId, 'booking.rescheduled', 'CONFIRMED'));
    await appendAudit(ddb, actor, 'bookings.reschedule', 'bookings', result.bookingId, `Rescheduled from ${bookingId}`, { newSlotId: newSlot.id });

    const newBooking = await getBooking(ddb, result.bookingId);
    const updatedNewSlot = await getSlot(ddb, result.slotId);
    return ok(c, toBookingDTO(newBooking!, updatedNewSlot, admin));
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
  currentDate: string | null; currentLabel: string | null;
  targetDate: string | null; targetLabel: string | null;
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
