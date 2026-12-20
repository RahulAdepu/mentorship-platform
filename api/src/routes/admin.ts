import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { generateId } from '../lib/crypto';
import { sanitize } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize } from '../middleware/rbac';
import { loadSettings } from '../services/settings';
import { enqueueNotifications, notificationsForBooking } from '../services/notifications';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

const OFFER_TTL_MS = 24 * 3600 * 1000;
const WAITLIST_TRANSITIONS: Record<string, string[]> = {
  WAITING: ['OFFERED', 'EXPIRED', 'CANCELLED'],
  OFFERED: ['CONVERTED', 'EXPIRED', 'CANCELLED'],
};

function resolveWaitlistStatus(w: Record<string, unknown>): string {
  if (w.status === 'OFFERED' && w.offer_expires_at && new Date(w.offer_expires_at as string).getTime() < Date.now()) return 'EXPIRED';
  return w.status as string;
}

export function adminRoutes() {
  const app = new Hono<HonoEnv>();

  app.post('/bookings', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.manage_all');
    const db = c.env.DB;
    const body = await c.req.json();

    const candidate = await db.prepare(
      "SELECT * FROM users WHERE id = ? AND role = 'CANDIDATE' AND status != 'SUSPENDED'"
    ).bind(body.candidateId).first();
    if (!candidate) throw new AppError('VALIDATION_ERROR', 'Choose a candidate account that is not suspended.');

    const slot = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(body.slotId).first();
    if (!slot || slot.slot_type === 'BREAK' || slot.status !== 'OPEN' || Number(slot.booked_count ?? 0) >= Number(slot.capacity ?? 0)) {
      throw new AppError('SLOT_FULL', 'This slot is unavailable for booking.');
    }

    const settings = await loadSettings(db);
    const now = new Date().toISOString();
    const activeCount = await db.prepare(
      `SELECT COUNT(*) as cnt FROM bookings b JOIN interview_slots s ON b.slot_id = s.id
       WHERE b.candidate_id = ? AND b.status = 'CONFIRMED' AND s.end_utc > ?`
    ).bind(candidate.id, now).first() as { cnt: number };
    if (activeCount.cnt >= settings.maxActiveBookingsPerCandidate) {
      throw new AppError('DUPLICATE_BOOKING', 'This candidate already has an active booking.');
    }

    const bookingId = generateId('bkg');
    const idemKey = generateId('manual');
    const newCount = Number(slot.booked_count ?? 0) + 1;
    const newStatus = newCount >= Number(slot.capacity ?? 0) ? 'FULL' : 'OPEN';

    await db.batch([
      db.prepare('UPDATE interview_slots SET booked_count = ?, status = ?, updated_at = ? WHERE id = ?')
        .bind(newCount, newStatus, now, slot.id),
      db.prepare(
        `INSERT INTO bookings (id, slot_id, candidate_id, status, attendance, topic_note, cancel_reason, calendar_sync_status, idempotency_key, created_at, updated_at)
         VALUES (?, ?, ?, 'CONFIRMED', 'PENDING', ?, '', 'PENDING', ?, ?, ?)`
      ).bind(bookingId, slot.id, candidate.id, sanitize(body.topicNote, 300), idemKey, now, now),
    ]);

    await enqueueNotifications(db, notificationsForBooking(candidate.email as string, bookingId, 'booking.confirmed', 'CONFIRMED'));
    await appendAudit(db, actor, 'bookings.manualCreate', 'bookings', bookingId, `Booked ${candidate.email} into ${slot.date_ist} ${slot.label}`);

    const booking = await db.prepare(
      `SELECT b.*, s.date_ist, s.start_utc, s.end_utc, s.duration_min, s.label,
              cu.full_name as candidate_name, cu.email as candidate_email,
              iu.full_name as interviewer_name
       FROM bookings b LEFT JOIN interview_slots s ON b.slot_id = s.id
       LEFT JOIN users cu ON b.candidate_id = cu.id LEFT JOIN users iu ON b.interviewer_id = iu.id
       WHERE b.id = ?`
    ).bind(bookingId).first();
    return ok(c, {
      id: booking!.id, slotId: booking!.slot_id,
      slotDateIst: booking!.date_ist ?? '', slotStartUtc: booking!.start_utc ?? '',
      slotEndUtc: booking!.end_utc ?? '', slotLabel: booking!.label ?? '',
      candidateId: booking!.candidate_id, candidateName: booking!.candidate_name ?? '',
      candidateEmail: booking!.candidate_email ?? '',
      interviewerId: booking!.interviewer_id || null, interviewerName: booking!.interviewer_name ?? null,
      status: booking!.status, attendance: booking!.attendance,
      topicNote: booking!.topic_note ?? '', createdAt: booking!.created_at, updatedAt: booking!.updated_at,
    }, 201);
  });

  app.post('/bookings/:id/assign', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.manage_all');
    const db = c.env.DB;
    const bookingId = c.req.param('id');
    const body = await c.req.json();

    const booking = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(bookingId).first();
    if (!booking) throw new AppError('NOT_FOUND', 'Booking not found.');
    if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'Only confirmed bookings can be assigned.');

    const slot = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(booking.slot_id).first();
    if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');

    const interviewerId = body.interviewerId ? String(body.interviewerId) : null;
    if (interviewerId === (booking.interviewer_id || null)) {
      return ok(c, { unchanged: true });
    }

    if (interviewerId) {
      const interviewer = await db.prepare(
        "SELECT * FROM users WHERE id = ? AND status = 'ACTIVE' AND role != 'CANDIDATE'"
      ).bind(interviewerId).first();
      if (!interviewer) throw new AppError('VALIDATION_ERROR', 'Choose an active interviewer.');

      const clash = await db.prepare(
        `SELECT b.id FROM bookings b JOIN interview_slots s ON b.slot_id = s.id
         WHERE b.id != ? AND b.interviewer_id = ? AND b.status = 'CONFIRMED'
         AND s.start_utc < ? AND s.end_utc > ?`
      ).bind(bookingId, interviewerId, slot.end_utc, slot.start_utc).first();
      if (clash) throw new AppError('CONFLICT', 'This interviewer already has an interview at this time.');

      const now = new Date().toISOString();
      await db.prepare('UPDATE bookings SET interviewer_id = ?, updated_at = ? WHERE id = ?').bind(interviewerId, now, bookingId).run();

      await enqueueNotifications(db, [
        { channel: 'EMAIL', template: 'interviewer.assigned', entityId: bookingId, email: interviewer.email as string },
      ]);
      await appendAudit(db, actor, 'bookings.assignInterviewer', 'bookings', bookingId, `Assigned ${interviewer.full_name}`, { interviewerId });
    } else {
      const now = new Date().toISOString();
      await db.prepare('UPDATE bookings SET interviewer_id = NULL, updated_at = ? WHERE id = ?').bind(now, bookingId).run();
      await appendAudit(db, actor, 'bookings.assignInterviewer', 'bookings', bookingId, 'Removed the interviewer');
    }

    return ok(c, { assigned: true, interviewerId });
  });

  app.get('/waitlists', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'waitlist.manage_all');
    const db = c.env.DB;

    const rows = await db.prepare(
      `SELECT w.*, s.date_ist as slot_date_ist, s.label as slot_label, u.full_name as candidate_name
       FROM waitlists w LEFT JOIN interview_slots s ON w.preferred_slot_id = s.id
       LEFT JOIN users u ON w.candidate_id = u.id
       ORDER BY w.target_date_ist DESC, w.position ASC`
    ).all();

    return ok(c, rows.results.map(w => ({
      id: w.id, candidateId: w.candidate_id, candidateName: w.candidate_name ?? '',
      targetDateIst: w.target_date_ist,
      preferredSlotId: w.preferred_slot_id || null,
      preferredSlotLabel: w.slot_date_ist ? `${w.slot_date_ist} · ${w.slot_label}` : null,
      status: resolveWaitlistStatus(w as Record<string, unknown>),
      position: Number(w.position),
      offerExpiresAt: (w.offer_expires_at as string) || null,
      createdAt: w.created_at,
    })));
  });

  app.patch('/waitlists/:id', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'waitlist.manage_all');
    const db = c.env.DB;
    const waitlistId = c.req.param('id');
    const body = await c.req.json();

    const entry = await db.prepare('SELECT * FROM waitlists WHERE id = ?').bind(waitlistId).first();
    if (!entry) throw new AppError('NOT_FOUND', 'Waitlist entry not found.');

    const current = resolveWaitlistStatus(entry as Record<string, unknown>);
    const next = String(body.status);
    const allowed = WAITLIST_TRANSITIONS[current] || [];
    if (!allowed.includes(next)) {
      throw new AppError('CONFLICT', `This waitlist entry cannot go from ${current} to ${next}.`);
    }

    if (next === 'CONVERTED') {
      const booked = await db.prepare(
        `SELECT b.id FROM bookings b JOIN interview_slots s ON b.slot_id = s.id
         WHERE b.candidate_id = ? AND b.status = 'CONFIRMED' AND s.date_ist = ?`
      ).bind(entry.candidate_id, entry.target_date_ist).first();
      if (!booked) throw new AppError('CONFLICT', 'Book the candidate on this date before marking the entry converted.');
    }

    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { status: next, updated_at: now };
    if (next === 'OFFERED') patch.offer_expires_at = new Date(Date.now() + OFFER_TTL_MS).toISOString();

    await db.prepare(
      'UPDATE waitlists SET status = ?, offer_expires_at = COALESCE(?, offer_expires_at), updated_at = ? WHERE id = ?'
    ).bind(next, patch.offer_expires_at || null, now, waitlistId).run();

    if (next === 'OFFERED') {
      const candidate = await db.prepare('SELECT email FROM users WHERE id = ?').bind(entry.candidate_id).first();
      if (candidate) {
        await enqueueNotifications(db, [
          { channel: 'EMAIL', template: 'waitlist.offered', entityId: waitlistId, email: candidate.email as string },
        ]);
      }
    }

    await appendAudit(db, actor, 'waitlist.updateStatus', 'waitlists', waitlistId, `${current} → ${next}`);

    const updated = await db.prepare(
      `SELECT w.*, s.date_ist as slot_date_ist, s.label as slot_label, u.full_name as candidate_name
       FROM waitlists w LEFT JOIN interview_slots s ON w.preferred_slot_id = s.id
       LEFT JOIN users u ON w.candidate_id = u.id WHERE w.id = ?`
    ).bind(waitlistId).first();
    return ok(c, {
      id: updated!.id, candidateId: updated!.candidate_id, candidateName: updated!.candidate_name ?? '',
      targetDateIst: updated!.target_date_ist,
      preferredSlotId: updated!.preferred_slot_id || null,
      preferredSlotLabel: updated!.slot_date_ist ? `${updated!.slot_date_ist} · ${updated!.slot_label}` : null,
      status: resolveWaitlistStatus(updated! as Record<string, unknown>),
      position: Number(updated!.position),
      offerExpiresAt: (updated!.offer_expires_at as string) || null,
      createdAt: updated!.created_at,
    });
  });

  app.get('/switch-requests', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'switch_requests.approve');
    const db = c.env.DB;

    const rows = await db.prepare(
      `SELECT r.*, b.slot_id as current_slot_id,
              cs.date_ist as current_date, cs.label as current_label,
              ts.date_ist as target_date, ts.label as target_label,
              u.full_name as requester_name
       FROM slot_switch_requests r
       LEFT JOIN bookings b ON r.requester_booking_id = b.id
       LEFT JOIN interview_slots cs ON b.slot_id = cs.id
       LEFT JOIN interview_slots ts ON r.target_slot_id = ts.id
       LEFT JOIN users u ON r.requester_id = u.id
       ORDER BY r.created_at DESC`
    ).all();

    return ok(c, rows.results.map(r => ({
      id: r.id, requesterBookingId: r.requester_booking_id, requesterId: r.requester_id,
      requesterName: r.requester_name ?? '',
      currentSlotLabel: r.current_date ? `${r.current_date} · ${r.current_label}` : '',
      targetSlotId: r.target_slot_id || null,
      targetSlotLabel: r.target_date ? `${r.target_date} · ${r.target_label}` : null,
      reason: r.reason ?? '', status: r.status, reviewNote: r.review_note ?? '',
      createdAt: r.created_at,
    })));
  });

  app.post('/switch-requests/:id/review', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'switch_requests.approve');
    const db = c.env.DB;
    const reqId = c.req.param('id');
    const body = await c.req.json();

    const approve = body.decision === 'APPROVE';
    if (!approve && body.decision !== 'REJECT') throw new AppError('VALIDATION_ERROR', 'Choose approve or reject.');
    const note = sanitize(body.reviewNote, 300);
    if (!approve && note.length < 3) throw new AppError('VALIDATION_ERROR', 'Add a short note explaining the rejection.');

    const entry = await db.prepare('SELECT * FROM slot_switch_requests WHERE id = ?').bind(reqId).first();
    if (!entry) throw new AppError('NOT_FOUND', 'Switch request not found.');
    if (entry.status !== 'PENDING' && entry.status !== 'COUNTERPARTY_ACCEPTED') {
      throw new AppError('CONFLICT', 'This switch request is already resolved.');
    }

    const booking = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(entry.requester_booking_id).first();
    if (!booking) throw new AppError('NOT_FOUND', 'Booking not found.');

    const now = new Date().toISOString();
    await db.prepare(
      'UPDATE slot_switch_requests SET status = ?, reviewed_by = ?, review_note = ?, updated_at = ? WHERE id = ?'
    ).bind(approve ? 'APPROVED' : 'REJECTED', actor.id, note, now, reqId).run();

    if (approve) {
      if (booking.status !== 'CONFIRMED') throw new AppError('CONFLICT', 'The original booking is no longer confirmed.');
      const oldSlot = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(booking.slot_id).first();
      const newSlot = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(entry.target_slot_id).first();
      if (!oldSlot || !newSlot) throw new AppError('NOT_FOUND', 'Slot not found.');

      if (newSlot.slot_type === 'BREAK' || newSlot.status !== 'OPEN' || Number(newSlot.booked_count ?? 0) >= Number(newSlot.capacity ?? 0)) {
        throw new AppError('SLOT_FULL', 'Target slot is unavailable.');
      }

      // Close old booking
      const oldCount = Math.max(0, Number(oldSlot.booked_count ?? 0) - 1);
      const oldSlotStatus = oldSlot.status === 'FULL' && oldCount < Number(oldSlot.capacity ?? 0) ? 'OPEN' : oldSlot.status as string;
      const newBookingId = generateId('bkg');
      const idemKey = `switch_${reqId}`;
      const newCount = Number(newSlot.booked_count ?? 0) + 1;
      const newSlotStatus = newCount >= Number(newSlot.capacity ?? 0) ? 'FULL' : 'OPEN';

      await db.batch([
        db.prepare("UPDATE bookings SET status = 'RESCHEDULED', cancel_reason = 'Slot switch approved', updated_at = ? WHERE id = ?").bind(now, booking.id),
        db.prepare('UPDATE interview_slots SET booked_count = ?, status = ?, updated_at = ? WHERE id = ?').bind(oldCount, oldSlotStatus, now, oldSlot.id),
        db.prepare('UPDATE interview_slots SET booked_count = ?, status = ?, updated_at = ? WHERE id = ?').bind(newCount, newSlotStatus, now, newSlot.id),
        db.prepare(
          `INSERT INTO bookings (id, slot_id, candidate_id, status, attendance, topic_note, cancel_reason, calendar_sync_status, rescheduled_from_id, idempotency_key, created_at, updated_at)
           VALUES (?, ?, ?, 'CONFIRMED', 'PENDING', ?, '', 'PENDING', ?, ?, ?, ?)`
        ).bind(newBookingId, newSlot.id, booking.candidate_id, booking.topic_note ?? '', booking.id, idemKey, now, now),
      ]);

      const candidateEmail = await db.prepare('SELECT email FROM users WHERE id = ?').bind(booking.candidate_id).first();
      if (candidateEmail) {
        await enqueueNotifications(db, notificationsForBooking(candidateEmail.email as string, newBookingId, 'booking.rescheduled', 'CONFIRMED'));
      }
    } else {
      const requester = await db.prepare('SELECT email FROM users WHERE id = ?').bind(entry.requester_id).first();
      if (requester) {
        await enqueueNotifications(db, [
          { channel: 'EMAIL', template: 'switch.rejected', entityId: reqId, email: requester.email as string },
        ]);
      }
    }

    await appendAudit(db, actor, 'switchRequests.review', 'slot_switch_requests', reqId, `${approve ? 'APPROVED' : 'REJECTED'}${note ? ': ' + note : ''}`);
    return ok(c, { status: approve ? 'APPROVED' : 'REJECTED', reviewNote: note });
  });

  return app;
}
