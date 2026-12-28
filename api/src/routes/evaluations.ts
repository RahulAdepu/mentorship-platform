import { Hono } from 'hono';
import { and, asc, desc, eq, notInArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { generateId } from '../lib/crypto';
import { sanitize } from '../lib/validate';
import { ok, okPage } from '../lib/response';
import { afterCondition, readPage, toPage, type SortKey } from '../lib/pagination';
import { appendAudit } from '../db/audit';
import { authorize, isAdmin } from '../middleware/rbac';
import { loadSettings } from '../services/settings';
import { enqueueNotifications } from '../services/notifications';
import { closeOpenRequestsStmts } from '../services/switch-requests';
import { getDb, type DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

type EvaluationRow = typeof schema.evaluations.$inferSelect;
type BookingRow = typeof schema.bookings.$inferSelect;

const EVALUATION_ORDER: SortKey[] = [
  { column: schema.evaluations.createdAt, dir: 'desc' },
  { column: schema.evaluations.id, dir: 'desc' },
];

const EARLY_START_MS = 15 * 60 * 1000;
const ATTENDANCE_VALUES = ['PRESENT', 'LATE', 'NO_SHOW', 'EXCUSED'];
const OUTCOMES = ['STRONG_YES', 'YES', 'MAYBE', 'NO', 'NEEDS_FOLLOWUP'];

const slots = schema.interviewSlots;
const candidateUser = alias(schema.users, 'cu');
const interviewerUser = alias(schema.users, 'iu');

type EvaluationJoinRow = {
  e: EvaluationRow;
  slotDateIst: string | null;
  slotLabel: string | null;
  candidateName: string | null;
  interviewerName: string | null;
};

function toEvaluationDTO(row: EvaluationJoinRow) {
  const e = row.e;
  return {
    id: e.id,
    bookingId: e.bookingId,
    candidateName: row.candidateName || '',
    slotDateIst: row.slotDateIst || '',
    slotLabel: row.slotLabel || '',
    interviewerId: e.interviewerId,
    interviewerName: row.interviewerName || '',
    criteriaScores: JSON.parse(e.criteriaScores || '[]'),
    overallScore: Number(e.overallScore ?? 0),
    outcome: e.outcome as string,
    privateNotes: e.privateNotes || '',
    candidateFeedback: e.candidateFeedback || '',
    isPublished: !!e.isPublished,
    publishedAt: e.publishedAt || null,
    updatedAt: e.updatedAt,
  };
}

function evaluationQuery(db: DrizzleDb) {
  return db
    .select({
      e: schema.evaluations,
      slotDateIst: slots.dateIst,
      slotLabel: slots.label,
      candidateName: candidateUser.fullName,
      interviewerName: interviewerUser.fullName,
    })
    .from(schema.evaluations)
    .innerJoin(schema.bookings, eq(schema.evaluations.bookingId, schema.bookings.id))
    .leftJoin(slots, eq(schema.bookings.slotId, slots.id))
    .leftJoin(candidateUser, eq(schema.bookings.candidateId, candidateUser.id))
    .leftJoin(interviewerUser, eq(schema.evaluations.interviewerId, interviewerUser.id));
}

function assignedQuery(db: DrizzleDb) {
  return db
    .select({
      b: schema.bookings,
      dateIst: slots.dateIst,
      startUtc: slots.startUtc,
      endUtc: slots.endUtc,
      durationMin: slots.durationMin,
      label: slots.label,
      candidateName: candidateUser.fullName,
      candidateEmail: candidateUser.email,
      interviewerName: interviewerUser.fullName,
    })
    .from(schema.bookings)
    .leftJoin(slots, eq(schema.bookings.slotId, slots.id))
    .leftJoin(candidateUser, eq(schema.bookings.candidateId, candidateUser.id))
    .leftJoin(interviewerUser, eq(schema.bookings.interviewerId, interviewerUser.id));
}

type AssignedRow = {
  b: BookingRow;
  dateIst: string | null;
  startUtc: string | null;
  endUtc: string | null;
  durationMin: number | null;
  label: string | null;
  candidateName: string | null;
  candidateEmail: string | null;
  interviewerName: string | null;
};

function toAssignedDTO(r: AssignedRow, attendanceFallback: boolean) {
  const b = r.b;
  return {
    id: b.id,
    slotId: b.slotId,
    slotDateIst: r.dateIst ?? '',
    slotStartUtc: r.startUtc ?? '',
    slotEndUtc: r.endUtc ?? '',
    slotDurationMin: Number(r.durationMin),
    slotLabel: r.label ?? '',
    candidateId: b.candidateId,
    candidateName: r.candidateName ?? '',
    candidateEmail: r.candidateEmail ?? '',
    interviewerId: b.interviewerId || null,
    interviewerName: r.interviewerName ?? null,
    status: b.status,
    attendance: attendanceFallback ? (b.attendance ?? 'PENDING') : b.attendance,
    topicNote: b.topicNote ?? '',
    // BookingDTO fields the interviewer pages share with every other booking list.
    cancelReason: b.cancelReason ?? '',
    calendarSyncStatus: b.calendarSyncStatus ?? 'NOT_STARTED',
    rescheduledFromId: b.rescheduledFromId || null,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}

async function requireConductable(db: DrizzleDb, actor: ActorInfo, bookingId: string) {
  const booking = await db
    .select()
    .from(schema.bookings)
    .where(eq(schema.bookings.id, String(bookingId ?? '')))
    .get();
  if (!booking) throw new AppError('NOT_FOUND', 'Booking not found.');
  const slot = await db.select().from(slots).where(eq(slots.id, booking.slotId)).get();
  if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');

  if (!isAdmin(actor.role) && booking.interviewerId !== actor.id) {
    throw new AppError('FORBIDDEN', 'This interview is not assigned to you.');
  }
  if (booking.status === 'CANCELLED' || booking.status === 'RESCHEDULED') {
    throw new AppError('CONFLICT', 'This booking is no longer active.');
  }
  if (new Date(slot.startUtc).getTime() - EARLY_START_MS > Date.now()) {
    throw new AppError('CONFLICT', 'This interview has not started yet.');
  }
  return { booking, slot };
}

export function evaluationsRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/assigned', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'bookings.view_assigned');
    const ddb = getDb(c.env.DB);
    const admin = isAdmin(actor.role);

    const rows = await assignedQuery(ddb)
      .where(
        and(
          notInArray(schema.bookings.status, ['CANCELLED', 'RESCHEDULED']),
          admin ? undefined : eq(schema.bookings.interviewerId, actor.id),
        ),
      )
      .orderBy(asc(slots.startUtc))
      .all();

    return ok(
      c,
      rows.map((r) => toAssignedDTO(r, true)),
    );
  });

  app.post('/attendance', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'evaluations.submit');
    const ddb = getDb(c.env.DB);
    const body = await readJsonObject(c);

    if (!ATTENDANCE_VALUES.includes(body.attendance))
      throw new AppError('VALIDATION_ERROR', 'Choose an attendance value.');

    const { booking } = await requireConductable(ddb, actor, body.bookingId);
    const attended = body.attendance === 'PRESENT' || body.attendance === 'LATE';

    if (!attended) {
      const scored = await ddb
        .select({ id: schema.evaluations.id })
        .from(schema.evaluations)
        .where(eq(schema.evaluations.bookingId, booking.id))
        .limit(1)
        .get();
      if (scored)
        throw new AppError('CONFLICT', 'This interview already has a scorecard, so it cannot be marked as missed.');
    }

    const now = new Date().toISOString();
    // The interview happened (or was missed): any request still open on this booking is closed with it.
    await ddb.batch([
      ddb
        .update(schema.bookings)
        .set({ attendance: body.attendance, status: attended ? 'COMPLETED' : 'NO_SHOW', updatedAt: now })
        .where(eq(schema.bookings.id, booking.id)),
      ...closeOpenRequestsStmts(ddb, booking.id, now),
    ]);

    await appendAudit(ddb, actor, 'bookings.markAttendance', 'bookings', booking.id, `Marked ${body.attendance}`);

    const updated = await assignedQuery(ddb).where(eq(schema.bookings.id, booking.id)).get();
    return ok(c, toAssignedDTO(updated!, false));
  });

  app.get('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'evaluations.view_private');
    const ddb = getDb(c.env.DB);
    const admin = isAdmin(actor.role);

    const page = readPage(c, EVALUATION_ORDER);

    const rows = await evaluationQuery(ddb)
      .where(
        and(
          admin ? undefined : eq(schema.evaluations.interviewerId, actor.id),
          afterCondition(EVALUATION_ORDER, page.after),
        ),
      )
      .orderBy(desc(schema.evaluations.createdAt), desc(schema.evaluations.id))
      .limit(page.limit + 1)
      .all();
    const { items, nextCursor } = toPage(rows, page, (r) => [r.e.createdAt, r.e.id]);
    return okPage(c, { items: items.map(toEvaluationDTO), nextCursor });
  });

  app.post('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'evaluations.submit');
    const ddb = getDb(c.env.DB);
    const body = await readJsonObject(c);

    if (!OUTCOMES.includes(body.outcome)) throw new AppError('VALIDATION_ERROR', 'Choose an outcome.');

    const { booking } = await requireConductable(ddb, actor, body.bookingId);
    if (booking.status === 'NO_SHOW')
      throw new AppError('CONFLICT', 'The candidate did not attend, so there is nothing to score.');

    const settings = await loadSettings(ddb);
    const rubric = settings.defaultRubric;
    const submitted = Array.isArray(body.scores) ? body.scores : [];
    const byId: Record<string, number> = {};
    for (const s of submitted) if (s) byId[s.criterionId] = s.score;

    const scores = rubric.map((criterion) => {
      const score = byId[criterion.id];
      if (typeof score !== 'number' || score !== Math.floor(score) || score < 1 || score > criterion.maxScore) {
        throw new AppError('VALIDATION_ERROR', `Score "${criterion.label}" from 1 to ${criterion.maxScore}.`);
      }
      return { criterionId: criterion.id, label: criterion.label, score, maxScore: criterion.maxScore };
    });

    const totalScore = scores.reduce((sum, s) => sum + s.score, 0);
    const maxTotal = scores.reduce((sum, s) => sum + s.maxScore, 0);
    const overallScore = Math.round((totalScore / maxTotal) * 50) / 10;

    const existing = await ddb
      .select()
      .from(schema.evaluations)
      .where(and(eq(schema.evaluations.bookingId, booking.id), eq(schema.evaluations.interviewerId, actor.id)))
      .get();

    if (existing && existing.isPublished)
      throw new AppError('CONFLICT', 'This scorecard is published. Unpublish it before editing.');

    const now = new Date().toISOString();
    const fields = {
      criteriaScores: JSON.stringify(scores),
      overallScore,
      outcome: body.outcome as EvaluationRow['outcome'],
      privateNotes: sanitize(body.privateNotes, 4000),
      candidateFeedback: sanitize(body.candidateFeedback, 4000),
    };

    if (existing) {
      await ddb
        .update(schema.evaluations)
        .set({ ...fields, updatedAt: now })
        .where(eq(schema.evaluations.id, existing.id))
        .run();
    } else {
      await ddb
        .insert(schema.evaluations)
        .values({
          id: generateId('evl'),
          bookingId: booking.id,
          interviewerId: actor.id,
          ...fields,
          isPublished: false,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }

    if (booking.status !== 'COMPLETED') {
      await ddb.batch([
        ddb
          .update(schema.bookings)
          .set({
            status: 'COMPLETED',
            attendance: sql`CASE WHEN ${schema.bookings.attendance} = 'PENDING' THEN 'PRESENT' ELSE ${schema.bookings.attendance} END`,
            updatedAt: now,
          })
          .where(eq(schema.bookings.id, booking.id)),
        ...closeOpenRequestsStmts(ddb, booking.id, now),
      ]);
    }

    await appendAudit(
      ddb,
      actor,
      'evaluations.save',
      'evaluations',
      existing?.id ?? 'new',
      `Saved scorecard for ${booking.id}`,
    );

    const saved = await evaluationQuery(ddb)
      .where(and(eq(schema.evaluations.bookingId, booking.id), eq(schema.evaluations.interviewerId, actor.id)))
      .get();
    return ok(c, toEvaluationDTO(saved!));
  });

  app.post('/:id/publish', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'evaluations.publish');
    const ddb = getDb(c.env.DB);
    const evalId = c.req.param('id');
    const body = await readJsonObject(c);
    const publish = body.publish === true;

    const evaluation = await ddb.select().from(schema.evaluations).where(eq(schema.evaluations.id, evalId)).get();
    if (!evaluation) throw new AppError('NOT_FOUND', 'Scorecard not found.');

    if (publish === !!evaluation.isPublished) {
      const full = await evaluationQuery(ddb).where(eq(schema.evaluations.id, evalId)).get();
      return ok(c, toEvaluationDTO(full!));
    }

    if (publish && (evaluation.candidateFeedback || '').length < 10) {
      throw new AppError('VALIDATION_ERROR', 'Add candidate feedback (at least 10 characters) before publishing.');
    }

    const now = new Date().toISOString();
    await ddb
      .update(schema.evaluations)
      .set({
        isPublished: publish,
        publishedAt: publish ? now : null,
        publishedBy: publish ? actor.id : null,
        updatedAt: now,
      })
      .where(eq(schema.evaluations.id, evalId))
      .run();

    if (publish) {
      const candidate = await ddb
        .select({ email: schema.users.email })
        .from(schema.bookings)
        .innerJoin(schema.users, eq(schema.bookings.candidateId, schema.users.id))
        .where(eq(schema.bookings.id, evaluation.bookingId))
        .get();
      if (candidate) {
        await enqueueNotifications(ddb, [
          { channel: 'EMAIL', template: 'evaluation.published', entityId: evalId, email: candidate.email },
        ]);
      }
    }

    await appendAudit(
      ddb,
      actor,
      publish ? 'evaluations.publish' : 'evaluations.unpublish',
      'evaluations',
      evalId,
      publish ? 'Published results to the candidate' : 'Withdrew published results',
    );

    const full = await evaluationQuery(ddb).where(eq(schema.evaluations.id, evalId)).get();
    return ok(c, toEvaluationDTO(full!));
  });

  return app;
}
