import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { generateId } from '../lib/crypto';
import { sanitize } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize, isAdmin } from '../middleware/rbac';
import { loadSettings } from '../services/settings';
import { enqueueNotifications, notificationsForBooking } from '../services/notifications';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

function _toSlotDTO(s: Record<string, unknown>) {
  return {
    id: s.id as string, dateIst: s.date_ist as string, startUtc: s.start_utc as string,
    endUtc: s.end_utc as string, label: s.label as string, durationMin: Number(s.duration_min),
    capacity: Number(s.capacity ?? 0), bookedCount: Number(s.booked_count ?? 0),
    status: s.status as string, bookingDeadlineUtc: s.booking_deadline_utc as string,
  };
}

function toBookingDTO(b: Record<string, unknown>, slot: Record<string, unknown> | null, withIdentity: boolean) {
  const dto: Record<string, unknown> = {
    id: b.id, slotId: b.slot_id,
    slotDateIst: slot?.date_ist ?? '', slotStartUtc: slot?.start_utc ?? '', slotEndUtc: slot?.end_utc ?? '',
    slotDurationMin: slot ? Number(slot.duration_min) : 60, slotLabel: slot?.label ?? '',
    candidateId: b.candidate_id, status: b.status,
    attendance: b.attendance ?? 'PENDING', topicNote: b.topic_note ?? '',
    cancelReason: b.cancel_reason ?? '', calendarSyncStatus: b.calendar_sync_status ?? 'NOT_STARTED',
    rescheduledFromId: b.rescheduled_from_id || null,
    createdAt: b.created_at, updatedAt: b.updated_at,
  };
  if (withIdentity) {
    dto.interviewerId = b.interviewer_id || null;
    dto.candidateName = b.candidate_name ?? '';
    dto.candidateEmail = b.candidate_email ?? '';
    dto.interviewerName = b.interviewer_name ?? null;
  }
  return dto;
}

async function getSlot(db: D1Database, slotId: string) {
  const slot = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(slotId).first();
  if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');
  return slot;
}

async function requireBookableSlot(db: D1Database, slotId: string) {
  const slot = await getSlot(db, slotId);
  if (slot.slot_type === 'BREAK' || slot.status !== 'OPEN' || Number(slot.booked_count ?? 0) >= Number(slot.capacity ?? 0)) {
    throw new AppError('SLOT_FULL', 'This slot is unavailable for booking.');
  }
  if (new Date(slot.start_utc as string).getTime() <= Date.now()) {
    throw new AppError('CUTOFF_PASSED', 'This slot has already started.');
  }
  return slot;
}

async function activeBookingCount(db: D1Database, candidateId: string): Promise<number> {
  const now = new Date().toISOString();
  const result = await db.prepare(
    `SELECT COUNT(*) as cnt FROM bookings b JOIN interview_slots s ON b.slot_id = s.id
     WHERE b.candidate_id = ? AND b.status = 'CONFIRMED' AND s.end_utc > ?`
  ).bind(candidateId, now).first() as { cnt: number };
  return result.cnt;
}

async function getCandidateEmail(db: D1Database, candidateId: string): Promise<string> {
  const user = await db.prepare('SELECT email FROM users WHERE id = ?').bind(candidateId).first();
  return (user?.email as string) || '';
}

async function insertConfirmedBooking(
  db: D1Database, candidateId: string, slot: Record<string, unknown>,
  opts: { topicNote: string; idempotencyKey: string; rescheduledFromId?: string },
) {
  const bookingId = generateId('bkg');
  const now = new Date().toISOString();
  const newCount = Number(slot.booked_count ?? 0) + 1;
  const newStatus = newCount >= Number(slot.capacity ?? 0) ? 'FULL' : 'OPEN';

  await db.batch([
    db.prepare('UPDATE interview_slots SET booked_count = ?, status = ?, updated_at = ? WHERE id = ?')
      .bind(newCount, newStatus, now, slot.id),
    db.prepare(
      `INSERT INTO bookings (id, slot_id, candidate_id, status, attendance, topic_note, cancel_reason, calendar_sync_status, rescheduled_from_id, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, 'CONFIRMED', 'PENDING', ?, '', 'PENDING', ?, ?, ?, ?)`
    ).bind(bookingId, slot.id, candidateId, opts.topicNote, opts.rescheduledFromId || null, opts.idempotencyKey, now, now),
    db.prepare(
      `UPDATE waitlists SET status = 'CONVERTED', updated_at = ? WHERE candidate_id = ? AND target_date_ist = ? AND status IN ('WAITING', 'OFFERED')`
    ).bind(now, candidateId, slot.date_ist),
  ]);

  return { bookingId, slotId: slot.id as string };
}

async function closeBooking(
  db: D1Database, booking: Record<string, unknown>, slot: Record<string, unknown>, status: string, reason: string,
) {
  const now = new Date().toISOString();
  const newCount = Math.max(0, Number(slot.booked_count ?? 0) - 1);
  const slotStatus = slot.status === 'FULL' && newCount < Number(slot.capacity ?? 0) ? 'OPEN' : slot.status as string;

  await db.batch([
    db.prepare('UPDATE bookings SET status = ?, cancel_reason = ?, updated_at = ? WHERE id = ?')
      .bind(status, reason, now, booking.id),
    db.prepare('UPDATE interview_slots SET booked_count = ?, status = ?, updated_at = ? WHERE id = ?')
      .bind(newCount, slotStatus, now, slot.id),
    db.prepare(
      `UPDATE slot_switch_requests SET status = 'CANCELLED', updated_at = ? WHERE requester_booking_id = ? AND status IN ('PENDING', 'COUNTERPARTY_ACCEPTED')`
    ).bind(now, booking.id),
  ]);
}

export function bookingsRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/mine', async (c) => {
    const actor = c.get('actor');
    const db = c.env.DB;
    const rows = await db.prepare(
      `SELECT b.*, s.date_ist, s.start_utc, s.end_utc, s.duration_min, s.label
       FROM bookings b LEFT JOIN interview_slots s ON b.slot_id = s.id
       WHERE b.candidate_id = ? ORDER BY b.created_at DESC`
    ).bind(actor.id).all();
    return ok(c, rows.results.map(r => toBookingDTO(r, r, false)));
  });

  app.get('/results', async (c) => {
    const actor = c.get('actor');
    const db = c.env.DB;
    const rows = await db.prepare(
      `SELECT e.id, e.booking_id, e.criteria_scores, e.overall_score, e.outcome, e.candidate_feedback, e.published_at, e.updated_at,
              s.date_ist as slot_date_ist, s.label as slot_label
       FROM evaluations e
       JOIN bookings b ON e.booking_id = b.id
       LEFT JOIN interview_slots s ON b.slot_id = s.id
       WHERE b.candidate_id = ? AND e.is_published = 1`
    ).bind(actor.id).all();
    return ok(c, rows.results.map(e => ({
      id: e.id, bookingId: e.booking_id,
      slotDateIst: e.slot_date_ist ?? '', slotLabel: e.slot_label ?? '',
      criteriaScores: JSON.parse((e.criteria_scores as string) || '[]'),
      overallScore: Number(e.overall_score ?? 0),
      outcome: e.outcome,
      candidateFeedback: e.candidate_feedback ?? '',
      publishedAt: e.published_at ?? e.updated_at,
    })));
  });

  app.get('/waitlist', async (c) => {
    const actor = c.get('actor');
    const db = c.env.DB;
    const rows = await db.prepare(
      `SELECT w.*, s.date_ist as slot_date_ist, s.label as slot_label
       FROM waitlists w LEFT JOIN interview_slots s ON w.preferred_slot_id = s.id
       WHERE w.candidate_id = ? ORDER BY w.created_at DESC`
    ).bind(actor.id).all();
    return ok(c, rows.results.map(w => toWaitlistDTO(w)));
  });

  app.post('/waitlist', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'waitlist.join_self');
    const db = c.env.DB;
    const body = await c.req.json();
    const date = String(body.targetDateIst ?? '');

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + 'T00:00:00Z').getUTCDay() !== 6) {
      throw new AppError('VALIDATION_ERROR', 'Waiting lists are only available for Saturdays.');
    }

    const existing = await db.prepare(
      "SELECT id FROM waitlists WHERE candidate_id = ? AND target_date_ist = ? AND status IN ('WAITING', 'OFFERED')"
    ).bind(actor.id, date).first();
    if (existing) throw new AppError('CONFLICT', 'You are already on the waiting list for this Saturday.');

    const maxPos = await db.prepare(
      "SELECT MAX(position) as max_pos FROM waitlists WHERE target_date_ist = ? AND status IN ('WAITING', 'OFFERED')"
    ).bind(date).first() as { max_pos: number | null };

    const id = generateId('wtl');
    const now = new Date().toISOString();
    await db.prepare(
      `INSERT INTO waitlists (id, candidate_id, target_date_ist, preferred_slot_id, status, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'WAITING', ?, ?, ?)`
    ).bind(id, actor.id, date, sanitize(body.preferredSlotId, 40) || null, (maxPos.max_pos ?? 0) + 1, now, now).run();

    await appendAudit(db, actor, 'waitlist.join', 'waitlists', id, `Joined waitlist for ${date}`);
    const created = await db.prepare(
      `SELECT w.*, s.date_ist as slot_date_ist, s.label as slot_label
       FROM waitlists w LEFT JOIN interview_slots s ON w.preferred_slot_id = s.id WHERE w.id = ?`
    ).bind(id).first();
    return ok(c, toWaitlistDTO(created!), 201);
  });

  app.delete('/waitlist/:id', async (c) => {
    const actor = c.get('actor');
    const db = c.env.DB;
    const waitlistId = c.req.param('id');

    const entry = await db.prepare('SELECT * FROM waitlists WHERE id = ?').bind(waitlistId).first();
    if (!entry) throw new AppError('NOT_FOUND', 'Waitlist entry not found.');
    if (!isAdmin(actor.role) && entry.candidate_id !== actor.id) throw new AppError('FORBIDDEN', 'You can only leave your own waitlist entry.');

    const status = resolveWaitlistStatus(entry);
    if (status !== 'WAITING' && status !== 'OFFERED') throw new AppError('CONFLICT', 'This waitlist entry is already closed.');

    const now = new Date().toISOString();
    await db.prepare("UPDATE waitlists SET status = 'CANCELLED', updated_at = ? WHERE id = ?").bind(now, waitlistId).run();
    await appendAudit(db, actor, 'waitlist.leave', 'waitlists', waitlistId, `Left waitlist for ${entry.target_date_ist}`);

    const updated = await db.prepare(
      `SELECT w.*, s.date_ist as slot_date_ist, s.label as slot_label
       FROM waitlists w LEFT JOIN interview_slots s ON w.preferred_slot_id = s.id WHERE w.id = ?`
    ).bind(waitlistId).first();
    return ok(c, toWaitlistDTO(updated!));
  });

  app.get('/switch-requests', async (c) => {
    const actor = c.get('actor');
    const db = c.env.DB;
    const rows = await db.prepare(
      `SELECT r.*, b.slot_id as current_slot_id,
              cs.date_ist as current_date, cs.label as current_label,
              ts.date_ist as target_date, ts.label as target_label
       FROM slot_switch_requests r
       LEFT JOIN bookings b ON r.requester_booking_id = b.id
       LEFT JOIN interview_slots cs ON b.slot_id = cs.id
       LEFT JOIN interview_slots ts ON r.target_slot_id = ts.id
       WHERE r.requester_id = ? ORDER BY r.created_at DESC`
    ).bind(actor.id).all();
    return ok(c, rows.results.map(toSwitchRequestDTO));
  });

  app.post('/switch-requests', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'switch_requests.create');
    const db = c.env.DB;
    const body = await c.req.json();
    const reason = sanitize(body.reason, 300);
    if (reason.length < 3) throw new AppError('VALIDATION_ERROR', 'Provide a brief reason for the switch request.');

    const booking = await db.prepare('SELECT * FROM bookings WHERE id = ? AND candidate_id = ?')
      .bind(body.requesterBookingId, actor.id).first();
    if (!booking) throw new AppError('FORBIDDEN', 'You can only request a switch for your own confirmed booking.');
    if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'Only confirmed bookings are eligible for slot switching.');

    const target = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(body.targetSlotId).first();
    if (!target || target.slot_type === 'BREAK' || target.id === booking.slot_id) {
      throw new AppError('VALIDATION_ERROR', 'Select a valid different interview slot.');
    }

    const pendingSwitch = await db.prepare(
      "SELECT id FROM slot_switch_requests WHERE requester_booking_id = ? AND status IN ('PENDING', 'COUNTERPARTY_ACCEPTED')"
    ).bind(booking.id).first();
    if (pendingSwitch) throw new AppError('CONFLICT', 'You already have a pending switch request for this booking.');

    const id = generateId('swr');
    const now = new Date().toISOString();
    await db.prepare(
      `INSERT INTO slot_switch_requests (id, requester_booking_id, requester_id, target_slot_id, reason, status, review_note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'PENDING', '', ?, ?)`
    ).bind(id, booking.id, actor.id, target.id, reason, now, now).run();

    await appendAudit(db, actor, 'switchRequests.create', 'slot_switch_requests', id, `Requested switch to ${target.label}`);

    const created = await db.prepare(
      `SELECT r.*, b.slot_id as current_slot_id,
              cs.date_ist as current_date, cs.label as current_label,
              ts.date_ist as target_date, ts.label as target_label
       FROM slot_switch_requests r
       LEFT JOIN bookings b ON r.requester_booking_id = b.id
       LEFT JOIN interview_slots cs ON b.slot_id = cs.id
       LEFT JOIN interview_slots ts ON r.target_slot_id = ts.id
       WHERE r.id = ?`
    ).bind(id).first();
    return ok(c, toSwitchRequestDTO(created!), 201);
  });

  app.delete('/switch-requests/:id', async (c) => {
    const actor = c.get('actor');
    const db = c.env.DB;
    const reqId = c.req.param('id');

    const entry = await db.prepare('SELECT * FROM slot_switch_requests WHERE id = ?').bind(reqId).first();
    if (!entry) throw new AppError('NOT_FOUND', 'Switch request not found.');
    if (!isAdmin(actor.role) && entry.requester_id !== actor.id) throw new AppError('FORBIDDEN', 'You can only cancel your own switch request.');
    if (entry.status !== 'PENDING' && entry.status !== 'COUNTERPARTY_ACCEPTED') throw new AppError('CONFLICT', 'This switch request is already resolved.');

    const now = new Date().toISOString();
    await db.prepare("UPDATE slot_switch_requests SET status = 'CANCELLED', updated_at = ? WHERE id = ?").bind(now, reqId).run();
    await appendAudit(db, actor, 'switchRequests.cancel', 'slot_switch_requests', reqId, 'Cancelled switch request');

    const updated = await db.prepare(
      `SELECT r.*, b.slot_id as current_slot_id,
              cs.date_ist as current_date, cs.label as current_label,
              ts.date_ist as target_date, ts.label as target_label
       FROM slot_switch_requests r
       LEFT JOIN bookings b ON r.requester_booking_id = b.id
       LEFT JOIN interview_slots cs ON b.slot_id = cs.id
       LEFT JOIN interview_slots ts ON r.target_slot_id = ts.id
       WHERE r.id = ?`
    ).bind(reqId).first();
    return ok(c, toSwitchRequestDTO(updated!));
  });

  app.get('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.manage_all');
    const db = c.env.DB;
    const dateIst = c.req.query('dateIst') || '';

    let sql = `SELECT b.*, s.date_ist, s.start_utc, s.end_utc, s.duration_min, s.label,
                      cu.full_name as candidate_name, cu.email as candidate_email,
                      iu.full_name as interviewer_name
               FROM bookings b
               LEFT JOIN interview_slots s ON b.slot_id = s.id
               LEFT JOIN users cu ON b.candidate_id = cu.id
               LEFT JOIN users iu ON b.interviewer_id = iu.id`;
    const binds: string[] = [];
    if (dateIst) { sql += ' WHERE s.date_ist = ?'; binds.push(dateIst); }
    sql += ' ORDER BY b.created_at DESC';

    const rows = await db.prepare(sql).bind(...binds).all();
    return ok(c, rows.results.map(r => toBookingDTO(r, r, true)));
  });

  app.post('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.book_self');
    const db = c.env.DB;
    const body = await c.req.json();
    const idemKey = sanitize(body.idempotencyKey, 80);
    if (!idemKey) throw new AppError('VALIDATION_ERROR', 'Missing idempotency key.');

    const settings = await loadSettings(db);
    if (!settings.bookingsOpen && actor.role === 'CANDIDATE') {
      throw new AppError('FORBIDDEN', 'Bookings are currently closed by administrators.');
    }

    const duplicate = await db.prepare(
      'SELECT * FROM bookings WHERE idempotency_key = ?'
    ).bind(idemKey).first();
    if (duplicate) {
      const slot = await getSlot(db, duplicate.slot_id as string);
      return ok(c, toBookingDTO(duplicate, slot, false));
    }

    if (await activeBookingCount(db, actor.id) >= settings.maxActiveBookingsPerCandidate) {
      throw new AppError('DUPLICATE_BOOKING', 'You already have an active booking. Cancel or reschedule it first.');
    }

    const slot = await requireBookableSlot(db, body.slotId);
    if (Date.now() > new Date(slot.booking_deadline_utc as string).getTime()) {
      throw new AppError('CUTOFF_PASSED', 'The booking deadline for this slot has passed.');
    }

    const result = await insertConfirmedBooking(db, actor.id, slot, {
      topicNote: sanitize(body.topicNote, 300), idempotencyKey: idemKey,
    });

    const email = await getCandidateEmail(db, actor.id);
    await enqueueNotifications(db, notificationsForBooking(email, result.bookingId, 'booking.confirmed', 'CONFIRMED'));
    await appendAudit(db, actor, 'bookings.create', 'bookings', result.bookingId, `Booked ${slot.date_ist} ${slot.label}`, { slotId: slot.id as string });

    const booking = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(result.bookingId).first();
    const updatedSlot = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(result.slotId).first();
    return ok(c, toBookingDTO(booking!, updatedSlot!, false), 201);
  });

  app.delete('/:id', async (c) => {
    const actor = c.get('actor');
    const db = c.env.DB;
    const bookingId = c.req.param('id');
    const body = await c.req.json();
    const reason = sanitize(body.reason, 300);
    if (reason.length < 3) throw new AppError('VALIDATION_ERROR', 'Please provide a cancellation reason (at least 3 characters).');

    const booking = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(bookingId).first();
    if (!booking) throw new AppError('NOT_FOUND', 'Booking not found.');
    const slot = await getSlot(db, booking.slot_id as string);

    const admin = isAdmin(actor.role);
    if (!admin && booking.candidate_id !== actor.id) throw new AppError('FORBIDDEN', 'You can only cancel your own booking.');
    if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'Only confirmed bookings can be cancelled.');

    if (!admin) {
      const settings = await loadSettings(db);
      const cutoffMs = new Date(slot.start_utc as string).getTime() - settings.cancelCutoffHours * 3600_000;
      if (Date.now() > cutoffMs) throw new AppError('CUTOFF_PASSED', 'Cancellation cutoff has passed. Contact an administrator.');
    }

    await closeBooking(db, booking, slot, 'CANCELLED', reason);

    const email = await getCandidateEmail(db, booking.candidate_id as string);
    await enqueueNotifications(db, notificationsForBooking(email, bookingId, 'booking.cancelled', 'CANCELLED'));
    await appendAudit(db, actor, 'bookings.cancel', 'bookings', bookingId, `Cancelled booking: ${reason}`);

    const updated = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(bookingId).first();
    return ok(c, toBookingDTO(updated!, slot, admin));
  });

  app.post('/:id/reschedule', async (c) => {
    const actor = c.get('actor');
    const db = c.env.DB;
    const bookingId = c.req.param('id');
    const body = await c.req.json();
    const reason = sanitize(body.reason, 300);
    if (reason.length < 3) throw new AppError('VALIDATION_ERROR', 'Please provide a reschedule reason.');
    const idemKey = sanitize(body.idempotencyKey, 80);
    if (!idemKey) throw new AppError('VALIDATION_ERROR', 'Missing idempotency key.');

    const booking = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(bookingId).first();
    if (!booking) throw new AppError('NOT_FOUND', 'Booking not found.');
    const slot = await getSlot(db, booking.slot_id as string);

    const admin = isAdmin(actor.role);
    if (!admin && booking.candidate_id !== actor.id) throw new AppError('FORBIDDEN', 'You can only reschedule your own booking.');

    const existingReschedule = await db.prepare(
      'SELECT * FROM bookings WHERE rescheduled_from_id = ? AND idempotency_key = ?'
    ).bind(bookingId, idemKey).first();
    if (existingReschedule) {
      const newSlot = await getSlot(db, existingReschedule.slot_id as string);
      return ok(c, toBookingDTO(existingReschedule, newSlot, admin));
    }

    if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'Only confirmed bookings can be rescheduled.');

    const settings = await loadSettings(db);
    if (!settings.bookingsOpen && !admin) throw new AppError('FORBIDDEN', 'Bookings are currently closed.');
    if (!admin) {
      const cutoffMs = new Date(slot.start_utc as string).getTime() - settings.cancelCutoffHours * 3600_000;
      if (Date.now() > cutoffMs) throw new AppError('CUTOFF_PASSED', 'Reschedule cutoff has passed.');
    }
    if (body.newSlotId === booking.slot_id) throw new AppError('VALIDATION_ERROR', 'Choose a different available slot.');

    const newSlot = await requireBookableSlot(db, body.newSlotId);
    if (Date.now() > new Date(newSlot.booking_deadline_utc as string).getTime()) {
      throw new AppError('CUTOFF_PASSED', 'The booking deadline for the new slot has passed.');
    }

    await closeBooking(db, booking, slot, 'RESCHEDULED', reason);
    const result = await insertConfirmedBooking(db, booking.candidate_id as string, newSlot, {
      topicNote: (booking.topic_note as string) || '', idempotencyKey: idemKey, rescheduledFromId: bookingId,
    });

    const email = await getCandidateEmail(db, booking.candidate_id as string);
    await enqueueNotifications(db, notificationsForBooking(email, result.bookingId, 'booking.rescheduled', 'CONFIRMED'));
    await appendAudit(db, actor, 'bookings.reschedule', 'bookings', result.bookingId, `Rescheduled from ${bookingId}`, { newSlotId: newSlot.id as string });

    const newBooking = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(result.bookingId).first();
    const updatedNewSlot = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(result.slotId).first();
    return ok(c, toBookingDTO(newBooking!, updatedNewSlot!, admin));
  });

  return app;
}

function resolveWaitlistStatus(w: Record<string, unknown>): string {
  if (w.status === 'OFFERED' && w.offer_expires_at && new Date(w.offer_expires_at as string).getTime() < Date.now()) {
    return 'EXPIRED';
  }
  return w.status as string;
}

function toWaitlistDTO(w: Record<string, unknown>) {
  const status = resolveWaitlistStatus(w);
  return {
    id: w.id as string,
    candidateId: w.candidate_id as string,
    targetDateIst: w.target_date_ist as string,
    preferredSlotId: (w.preferred_slot_id as string) || null,
    preferredSlotLabel: w.slot_date_ist ? `${w.slot_date_ist} · ${w.slot_label}` : null,
    status,
    position: Number(w.position),
    offerExpiresAt: (w.offer_expires_at as string) || null,
    createdAt: w.created_at as string,
  };
}

function toSwitchRequestDTO(r: Record<string, unknown>) {
  return {
    id: r.id as string,
    requesterBookingId: r.requester_booking_id as string,
    requesterId: r.requester_id as string,
    currentSlotLabel: r.current_date ? `${r.current_date} · ${r.current_label}` : '',
    targetSlotId: (r.target_slot_id as string) || null,
    targetSlotLabel: r.target_date ? `${r.target_date} · ${r.target_label}` : null,
    reason: (r.reason as string) || '',
    status: r.status as string,
    reviewNote: (r.review_note as string) || '',
    createdAt: r.created_at as string,
  };
}
