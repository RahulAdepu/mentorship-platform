import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { generateId } from '../lib/crypto';
import { sanitize } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize, isAdmin } from '../middleware/rbac';
import { loadSettings } from '../services/settings';
import { enqueueNotifications } from '../services/notifications';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

const EARLY_START_MS = 15 * 60 * 1000;
const ATTENDANCE_VALUES = ['PRESENT', 'LATE', 'NO_SHOW', 'EXCUSED'];
const OUTCOMES = ['STRONG_YES', 'YES', 'MAYBE', 'NO', 'NEEDS_FOLLOWUP'];

function toEvaluationDTO(e: Record<string, unknown>) {
  return {
    id: e.id as string,
    bookingId: e.booking_id as string,
    candidateName: (e.candidate_name as string) || '',
    slotDateIst: (e.slot_date_ist as string) || '',
    slotLabel: (e.slot_label as string) || '',
    interviewerId: e.interviewer_id as string,
    interviewerName: (e.interviewer_name as string) || '',
    criteriaScores: JSON.parse((e.criteria_scores as string) || '[]'),
    overallScore: Number(e.overall_score ?? 0),
    outcome: e.outcome as string,
    privateNotes: (e.private_notes as string) || '',
    candidateFeedback: (e.candidate_feedback as string) || '',
    isPublished: !!(e.is_published),
    publishedAt: (e.published_at as string) || null,
    updatedAt: e.updated_at as string,
  };
}

async function requireConductable(db: D1Database, actor: ActorInfo, bookingId: string) {
  const booking = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(bookingId).first();
  if (!booking) throw new AppError('NOT_FOUND', 'Booking not found.');
  const slot = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(booking.slot_id).first();
  if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');

  if (!isAdmin(actor.role) && booking.interviewer_id !== actor.id) {
    throw new AppError('FORBIDDEN', 'This interview is not assigned to you.');
  }
  if (booking.status === 'CANCELLED' || booking.status === 'RESCHEDULED') {
    throw new AppError('CONFLICT', 'This booking is no longer active.');
  }
  if (new Date(slot.start_utc as string).getTime() - EARLY_START_MS > Date.now()) {
    throw new AppError('CONFLICT', 'This interview has not started yet.');
  }
  return { booking, slot };
}

export function evaluationsRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/assigned', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.view_assigned');
    const db = c.env.DB;
    const admin = isAdmin(actor.role);

    let sql = `SELECT b.*, s.date_ist, s.start_utc, s.end_utc, s.duration_min, s.label,
                      cu.full_name as candidate_name, cu.email as candidate_email,
                      iu.full_name as interviewer_name
               FROM bookings b
               LEFT JOIN interview_slots s ON b.slot_id = s.id
               LEFT JOIN users cu ON b.candidate_id = cu.id
               LEFT JOIN users iu ON b.interviewer_id = iu.id
               WHERE b.status NOT IN ('CANCELLED', 'RESCHEDULED')`;
    if (!admin) sql += ` AND b.interviewer_id = ?`;
    sql += ' ORDER BY s.start_utc ASC';

    const rows = admin
      ? await db.prepare(sql).all()
      : await db.prepare(sql).bind(actor.id).all();

    return ok(c, rows.results.map(r => ({
      id: r.id, slotId: r.slot_id,
      slotDateIst: r.date_ist ?? '', slotStartUtc: r.start_utc ?? '',
      slotEndUtc: r.end_utc ?? '', slotDurationMin: Number(r.duration_min),
      slotLabel: r.label ?? '',
      candidateId: r.candidate_id, candidateName: r.candidate_name ?? '',
      candidateEmail: r.candidate_email ?? '',
      interviewerId: r.interviewer_id || null, interviewerName: r.interviewer_name ?? null,
      status: r.status, attendance: r.attendance ?? 'PENDING',
      topicNote: r.topic_note ?? '', calendarSyncStatus: r.calendar_sync_status ?? 'NOT_STARTED',
      createdAt: r.created_at, updatedAt: r.updated_at,
    })));
  });

  app.post('/attendance', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'evaluations.submit');
    const db = c.env.DB;
    const body = await c.req.json();

    if (!ATTENDANCE_VALUES.includes(body.attendance)) throw new AppError('VALIDATION_ERROR', 'Choose an attendance value.');

    const { booking } = await requireConductable(db, actor, body.bookingId);
    const attended = body.attendance === 'PRESENT' || body.attendance === 'LATE';

    if (!attended) {
      const scored = await db.prepare('SELECT id FROM evaluations WHERE booking_id = ? LIMIT 1').bind(booking.id).first();
      if (scored) throw new AppError('CONFLICT', 'This interview already has a scorecard, so it cannot be marked as missed.');
    }

    const now = new Date().toISOString();
    await db.prepare(
      'UPDATE bookings SET attendance = ?, status = ?, updated_at = ? WHERE id = ?'
    ).bind(body.attendance, attended ? 'COMPLETED' : 'NO_SHOW', now, booking.id).run();

    await appendAudit(db, actor, 'bookings.markAttendance', 'bookings', booking.id as string, `Marked ${body.attendance}`);

    const updated = await db.prepare(
      `SELECT b.*, s.date_ist, s.start_utc, s.end_utc, s.duration_min, s.label,
              cu.full_name as candidate_name, cu.email as candidate_email,
              iu.full_name as interviewer_name
       FROM bookings b
       LEFT JOIN interview_slots s ON b.slot_id = s.id
       LEFT JOIN users cu ON b.candidate_id = cu.id
       LEFT JOIN users iu ON b.interviewer_id = iu.id
       WHERE b.id = ?`
    ).bind(booking.id).first();
    return ok(c, {
      id: updated!.id, slotId: updated!.slot_id,
      slotDateIst: updated!.date_ist ?? '', slotStartUtc: updated!.start_utc ?? '',
      slotEndUtc: updated!.end_utc ?? '', slotDurationMin: Number(updated!.duration_min),
      slotLabel: updated!.label ?? '',
      candidateId: updated!.candidate_id, candidateName: updated!.candidate_name ?? '',
      candidateEmail: updated!.candidate_email ?? '',
      interviewerId: updated!.interviewer_id || null, interviewerName: updated!.interviewer_name ?? null,
      status: updated!.status, attendance: updated!.attendance,
      topicNote: updated!.topic_note ?? '', calendarSyncStatus: updated!.calendar_sync_status ?? 'NOT_STARTED',
      createdAt: updated!.created_at, updatedAt: updated!.updated_at,
    });
  });

  app.get('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'evaluations.view_private');
    const db = c.env.DB;
    const admin = isAdmin(actor.role);

    let sql = `SELECT e.*, b.candidate_id, b.slot_id,
                      s.date_ist as slot_date_ist, s.label as slot_label,
                      cu.full_name as candidate_name,
                      iu.full_name as interviewer_name
               FROM evaluations e
               JOIN bookings b ON e.booking_id = b.id
               LEFT JOIN interview_slots s ON b.slot_id = s.id
               LEFT JOIN users cu ON b.candidate_id = cu.id
               LEFT JOIN users iu ON e.interviewer_id = iu.id`;
    if (!admin) sql += ' WHERE e.interviewer_id = ?';
    sql += ' ORDER BY e.created_at DESC';

    const rows = admin ? await db.prepare(sql).all() : await db.prepare(sql).bind(actor.id).all();
    return ok(c, rows.results.map(toEvaluationDTO));
  });

  app.post('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'evaluations.submit');
    const db = c.env.DB;
    const body = await c.req.json();

    if (!OUTCOMES.includes(body.outcome)) throw new AppError('VALIDATION_ERROR', 'Choose an outcome.');

    const { booking } = await requireConductable(db, actor, body.bookingId);
    if (booking.status === 'NO_SHOW') throw new AppError('CONFLICT', 'The candidate did not attend, so there is nothing to score.');

    const settings = await loadSettings(db);
    const rubric = settings.defaultRubric;
    const submitted = Array.isArray(body.scores) ? body.scores : [];
    const byId: Record<string, number> = {};
    for (const s of submitted) if (s) byId[s.criterionId] = s.score;

    const scores = rubric.map(criterion => {
      const score = byId[criterion.id];
      if (typeof score !== 'number' || score !== Math.floor(score) || score < 1 || score > criterion.maxScore) {
        throw new AppError('VALIDATION_ERROR', `Score "${criterion.label}" from 1 to ${criterion.maxScore}.`);
      }
      return { criterionId: criterion.id, label: criterion.label, score, maxScore: criterion.maxScore };
    });

    const totalScore = scores.reduce((sum, s) => sum + s.score, 0);
    const maxTotal = scores.reduce((sum, s) => sum + s.maxScore, 0);
    const overallScore = Math.round((totalScore / maxTotal) * 50) / 10;

    const existing = await db.prepare(
      'SELECT * FROM evaluations WHERE booking_id = ? AND interviewer_id = ?'
    ).bind(booking.id, actor.id).first();

    if (existing && existing.is_published) throw new AppError('CONFLICT', 'This scorecard is published. Unpublish it before editing.');

    const now = new Date().toISOString();
    const fields = {
      criteriaScores: JSON.stringify(scores),
      overallScore,
      outcome: body.outcome,
      privateNotes: sanitize(body.privateNotes, 4000),
      candidateFeedback: sanitize(body.candidateFeedback, 4000),
    };

    if (existing) {
      await db.prepare(
        'UPDATE evaluations SET criteria_scores = ?, overall_score = ?, outcome = ?, private_notes = ?, candidate_feedback = ?, updated_at = ? WHERE id = ?'
      ).bind(fields.criteriaScores, fields.overallScore, fields.outcome, fields.privateNotes, fields.candidateFeedback, now, existing.id).run();
    } else {
      const evalId = generateId('evl');
      await db.prepare(
        `INSERT INTO evaluations (id, booking_id, interviewer_id, criteria_scores, overall_score, outcome, private_notes, candidate_feedback, is_published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).bind(evalId, booking.id, actor.id, fields.criteriaScores, fields.overallScore, fields.outcome, fields.privateNotes, fields.candidateFeedback, now, now).run();
    }

    if (booking.status !== 'COMPLETED') {
      await db.prepare(
        "UPDATE bookings SET status = 'COMPLETED', attendance = CASE WHEN attendance = 'PENDING' THEN 'PRESENT' ELSE attendance END, updated_at = ? WHERE id = ?"
      ).bind(now, booking.id).run();
    }

    await appendAudit(db, actor, 'evaluations.save', 'evaluations', existing?.id as string ?? 'new', `Saved scorecard for ${booking.id}`);

    const saved = await db.prepare(
      `SELECT e.*, b.candidate_id, b.slot_id,
              s.date_ist as slot_date_ist, s.label as slot_label,
              cu.full_name as candidate_name,
              iu.full_name as interviewer_name
       FROM evaluations e
       JOIN bookings b ON e.booking_id = b.id
       LEFT JOIN interview_slots s ON b.slot_id = s.id
       LEFT JOIN users cu ON b.candidate_id = cu.id
       LEFT JOIN users iu ON e.interviewer_id = iu.id
       WHERE e.booking_id = ? AND e.interviewer_id = ?`
    ).bind(booking.id, actor.id).first();
    return ok(c, toEvaluationDTO(saved!));
  });

  app.post('/:id/publish', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'evaluations.publish');
    const db = c.env.DB;
    const evalId = c.req.param('id');
    const body = await c.req.json();
    const publish = body.publish === true;

    const evaluation = await db.prepare('SELECT * FROM evaluations WHERE id = ?').bind(evalId).first();
    if (!evaluation) throw new AppError('NOT_FOUND', 'Scorecard not found.');

    if (publish === !!(evaluation.is_published)) {
      const full = await db.prepare(
        `SELECT e.*, b.candidate_id, s.date_ist as slot_date_ist, s.label as slot_label,
                cu.full_name as candidate_name, iu.full_name as interviewer_name
         FROM evaluations e JOIN bookings b ON e.booking_id = b.id
         LEFT JOIN interview_slots s ON b.slot_id = s.id
         LEFT JOIN users cu ON b.candidate_id = cu.id LEFT JOIN users iu ON e.interviewer_id = iu.id
         WHERE e.id = ?`
      ).bind(evalId).first();
      return ok(c, toEvaluationDTO(full!));
    }

    if (publish && ((evaluation.candidate_feedback as string) || '').length < 10) {
      throw new AppError('VALIDATION_ERROR', 'Add candidate feedback (at least 10 characters) before publishing.');
    }

    const now = new Date().toISOString();
    await db.prepare(
      'UPDATE evaluations SET is_published = ?, published_at = ?, published_by = ?, updated_at = ? WHERE id = ?'
    ).bind(publish ? 1 : 0, publish ? now : null, publish ? actor.id : null, now, evalId).run();

    if (publish) {
      const booking = await db.prepare('SELECT candidate_id FROM bookings WHERE id = ?').bind(evaluation.booking_id).first();
      if (booking) {
        const candidate = await db.prepare('SELECT email FROM users WHERE id = ?').bind(booking.candidate_id).first();
        if (candidate) {
          await enqueueNotifications(db, [
            { channel: 'EMAIL', template: 'evaluation.published', entityId: evalId, email: candidate.email as string },
          ]);
        }
      }
    }

    await appendAudit(db, actor, publish ? 'evaluations.publish' : 'evaluations.unpublish', 'evaluations', evalId,
      publish ? 'Published results to the candidate' : 'Withdrew published results');

    const full = await db.prepare(
      `SELECT e.*, b.candidate_id, s.date_ist as slot_date_ist, s.label as slot_label,
              cu.full_name as candidate_name, iu.full_name as interviewer_name
       FROM evaluations e JOIN bookings b ON e.booking_id = b.id
       LEFT JOIN interview_slots s ON b.slot_id = s.id
       LEFT JOIN users cu ON b.candidate_id = cu.id LEFT JOIN users iu ON e.interviewer_id = iu.id
       WHERE e.id = ?`
    ).bind(evalId).first();
    return ok(c, toEvaluationDTO(full!));
  });

  return app;
}
