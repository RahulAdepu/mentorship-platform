import { Hono } from 'hono';
import { and, desc, eq, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { generateId } from '../lib/crypto';
import { sanitize, isSafeUrl } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize, isAdmin } from '../middleware/rbac';
import { enqueueNotifications } from '../services/notifications';
import { getDb, type DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

type ChangeRequestRow = typeof schema.changeRequests.$inferSelect;
type DemoRow = typeof schema.technicalDemos.$inferSelect;

const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const CR_TRANSITIONS: Record<string, string[]> = {
  PROPOSED: ['TRIAGED', 'REJECTED'],
  TRIAGED: ['IN_PROGRESS', 'REJECTED'],
  IN_PROGRESS: ['IN_REVIEW', 'TRIAGED'],
  IN_REVIEW: ['APPROVED', 'IN_PROGRESS', 'REJECTED'],
  APPROVED: ['DEPLOYED', 'IN_PROGRESS'],
  DEPLOYED: [],
  REJECTED: ['PROPOSED'],
};

const requestedByUser = alias(schema.users, 'ru');
const assignedToUser = alias(schema.users, 'au');

function toCrDTO(row: { cr: ChangeRequestRow; requestedByName: string | null; assignedToName: string | null }) {
  const r = row.cr;
  return {
    id: r.id,
    title: r.title,
    description: r.description ?? '',
    category: r.category ?? '',
    priority: r.priority,
    status: r.status,
    requestedByName: row.requestedByName ?? '',
    assignedTo: r.assignedTo || null,
    assignedToName: row.assignedToName || null,
    devNotes: r.devNotes ?? '',
    qaNotes: r.qaNotes ?? '',
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function toDemoDTO(d: DemoRow, presenterName: string | null, attendeeNames: string[]) {
  const ids: string[] = JSON.parse(d.attendeeIds || '[]');
  return {
    id: d.id,
    title: d.title,
    presenterId: d.presenterId,
    presenterName: presenterName ?? '',
    startUtc: d.startUtc,
    endUtc: d.endUtc,
    meetingLink: d.meetingLink ?? '',
    attendeeIds: ids,
    attendeeNames,
    status: d.status,
    summaryNotes: d.summaryNotes ?? '',
    calendarSyncStatus: d.calendarSyncStatus ?? 'NOT_STARTED',
  };
}

function changeRequestQuery(db: DrizzleDb) {
  return db
    .select({
      cr: schema.changeRequests,
      requestedByName: requestedByUser.fullName,
      assignedToName: assignedToUser.fullName,
    })
    .from(schema.changeRequests)
    .leftJoin(requestedByUser, eq(schema.changeRequests.requestedBy, requestedByUser.id))
    .leftJoin(assignedToUser, eq(schema.changeRequests.assignedTo, assignedToUser.id));
}

function demoQuery(db: DrizzleDb) {
  return db
    .select({ d: schema.technicalDemos, presenterName: schema.users.fullName })
    .from(schema.technicalDemos)
    .leftJoin(schema.users, eq(schema.technicalDemos.presenterId, schema.users.id));
}

async function attendeeNames(db: DrizzleDb, ids: string[]): Promise<string[]> {
  const names: string[] = [];
  for (const id of ids) {
    const u = await db
      .select({ fullName: schema.users.fullName })
      .from(schema.users)
      .where(eq(schema.users.id, id))
      .get();
    names.push(u ? u.fullName : 'Unknown');
  }
  return names;
}

async function findActiveStaff(db: DrizzleDb, userId: string) {
  return db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.id, userId), eq(schema.users.status, 'ACTIVE'), ne(schema.users.role, 'CANDIDATE')))
    .get();
}

export function opsRoutes() {
  const app = new Hono<HonoEnv>();

  // --- Change Requests ---

  app.get('/change-requests', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.cr_manage');
    const ddb = getDb(c.env.DB);

    const rows = await changeRequestQuery(ddb).orderBy(desc(schema.changeRequests.createdAt)).all();
    return ok(c, rows.map(toCrDTO));
  });

  app.post('/change-requests', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.cr_manage');
    const ddb = getDb(c.env.DB);
    const body = await readJsonObject(c);

    const title = sanitize(body.title, 100);
    const description = sanitize(body.description, 4000);
    if (title.length < 3 || description.length < 5)
      throw new AppError('VALIDATION_ERROR', 'Add a title and a short description.');
    if (!PRIORITIES.includes(body.priority)) throw new AppError('VALIDATION_ERROR', 'Choose a priority from P0 to P3.');

    const id = generateId('crq');
    const now = new Date().toISOString();
    await ddb
      .insert(schema.changeRequests)
      .values({
        id,
        title,
        description,
        category: sanitize(body.category, 100) || 'General',
        priority: body.priority,
        status: 'PROPOSED',
        requestedBy: actor.id,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    await appendAudit(ddb, actor, 'changeRequests.create', 'change_requests', id, `${body.priority} ${title}`);

    const created = await changeRequestQuery(ddb).where(eq(schema.changeRequests.id, id)).get();
    return ok(c, toCrDTO(created!), 201);
  });

  app.patch('/change-requests/:id', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.cr_manage');
    const ddb = getDb(c.env.DB);
    const crId = c.req.param('id');
    const body = await readJsonObject(c);

    const cr = await ddb.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, crId)).get();
    if (!cr) throw new AppError('NOT_FOUND', 'Change request not found.');

    const updates: Partial<typeof schema.changeRequests.$inferInsert> = {};

    if (body.status !== undefined && body.status !== cr.status) {
      const allowed = CR_TRANSITIONS[cr.status] || [];
      if (!allowed.includes(body.status))
        throw new AppError('CONFLICT', `Cannot go from ${cr.status} to ${body.status}.`);
      updates.status = body.status;
    }
    if (body.priority !== undefined) {
      if (!PRIORITIES.includes(body.priority))
        throw new AppError('VALIDATION_ERROR', 'Choose a priority from P0 to P3.');
      updates.priority = body.priority;
    }
    if (body.assignedTo !== undefined) {
      if (body.assignedTo) {
        const staff = await findActiveStaff(ddb, String(body.assignedTo));
        if (!staff) throw new AppError('VALIDATION_ERROR', 'Assign an active team member.');
      }
      updates.assignedTo = body.assignedTo || null;
    }
    if (body.devNotes !== undefined) updates.devNotes = sanitize(body.devNotes, 4000);
    if (body.qaNotes !== undefined) updates.qaNotes = sanitize(body.qaNotes, 4000);

    if (Object.keys(updates).length) {
      updates.updatedAt = new Date().toISOString();
      await ddb.update(schema.changeRequests).set(updates).where(eq(schema.changeRequests.id, crId)).run();
    }

    const summary = body.status && body.status !== cr.status ? `${cr.status} → ${body.status}` : 'Updated details';
    await appendAudit(ddb, actor, 'changeRequests.update', 'change_requests', crId, summary);

    const updated = await changeRequestQuery(ddb).where(eq(schema.changeRequests.id, crId)).get();
    return ok(c, toCrDTO(updated!));
  });

  // --- Demos ---

  app.get('/demos', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.demos_manage');
    const ddb = getDb(c.env.DB);
    const admin = isAdmin(actor.role);

    const rows = await demoQuery(ddb).orderBy(desc(schema.technicalDemos.startUtc)).all();

    const out = [];
    for (const { d, presenterName } of rows) {
      const ids: string[] = JSON.parse(d.attendeeIds || '[]');
      if (!admin && d.presenterId !== actor.id && !ids.includes(actor.id)) continue;
      out.push(toDemoDTO(d, presenterName, await attendeeNames(ddb, ids)));
    }
    return ok(c, out);
  });

  app.post('/demos', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.cr_manage');
    const ddb = getDb(c.env.DB);
    const body = await readJsonObject(c);

    const title = sanitize(body.title, 100);
    if (title.length < 3) throw new AppError('VALIDATION_ERROR', 'Add a title for the demo.');
    const start = new Date(body.startUtc).getTime();
    const end = new Date(body.endUtc).getTime();
    if (isNaN(start) || isNaN(end) || end <= start)
      throw new AppError('VALIDATION_ERROR', 'The end time must be after the start time.');
    if (start <= Date.now()) throw new AppError('VALIDATION_ERROR', 'Schedule the demo in the future.');
    const link = sanitize(body.meetingLink, 500);
    if (link && !isSafeUrl(link))
      throw new AppError('VALIDATION_ERROR', 'The meeting link must start with http:// or https://.');

    const presenter = await findActiveStaff(ddb, String(body.presenterId ?? ''));
    if (!presenter) throw new AppError('VALIDATION_ERROR', 'Choose an active presenter.');

    const attendeeIds: string[] = (Array.isArray(body.attendeeIds) ? body.attendeeIds : [])
      .map(String)
      .filter((id: string, i: number, all: string[]) => id !== presenter.id && all.indexOf(id) === i);

    for (const id of attendeeIds) {
      const staff = await findActiveStaff(ddb, id);
      if (!staff) throw new AppError('VALIDATION_ERROR', 'Attendees must be active team members.');
    }

    const id = generateId('dmo');
    const now = new Date().toISOString();
    await ddb
      .insert(schema.technicalDemos)
      .values({
        id,
        title,
        presenterId: presenter.id,
        startUtc: new Date(start).toISOString(),
        endUtc: new Date(end).toISOString(),
        meetingLink: link,
        attendeeIds: JSON.stringify(attendeeIds),
        status: 'SCHEDULED',
        summaryNotes: '',
        calendarSyncStatus: 'PENDING',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    await enqueueNotifications(ddb, [
      { channel: 'CALENDAR', template: 'demo.upsert', entityId: id, revision: 1, email: presenter.email },
    ]);
    await appendAudit(ddb, actor, 'demos.create', 'technical_demos', id, `Scheduled ${title}`);

    const created = await demoQuery(ddb).where(eq(schema.technicalDemos.id, id)).get();
    return ok(c, toDemoDTO(created!.d, created!.presenterName, await attendeeNames(ddb, attendeeIds)), 201);
  });

  app.patch('/demos/:id', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.cr_manage');
    const ddb = getDb(c.env.DB);
    const demoId = c.req.param('id');
    const body = await readJsonObject(c);

    const demo = await ddb.select().from(schema.technicalDemos).where(eq(schema.technicalDemos.id, demoId)).get();
    if (!demo) throw new AppError('NOT_FOUND', 'Demo not found.');

    const updates: Partial<typeof schema.technicalDemos.$inferInsert> = {};

    if (body.status !== undefined) {
      if (!['COMPLETED', 'CANCELLED'].includes(body.status))
        throw new AppError('VALIDATION_ERROR', 'Demos can be completed or cancelled.');
      if (demo.status !== 'SCHEDULED') throw new AppError('CONFLICT', 'This demo is already closed.');
      updates.status = body.status;
    }
    if (body.summaryNotes !== undefined) updates.summaryNotes = sanitize(body.summaryNotes, 4000);

    if (Object.keys(updates).length) {
      updates.updatedAt = new Date().toISOString();
      await ddb.update(schema.technicalDemos).set(updates).where(eq(schema.technicalDemos.id, demoId)).run();
    }

    if (body.status === 'CANCELLED') {
      const presenter = await ddb
        .select({ email: schema.users.email })
        .from(schema.users)
        .where(eq(schema.users.id, demo.presenterId))
        .get();
      if (presenter) {
        await enqueueNotifications(ddb, [
          { channel: 'CALENDAR', template: 'demo.delete', entityId: demoId, email: presenter.email },
        ]);
      }
    }

    await appendAudit(
      ddb,
      actor,
      'demos.update',
      'technical_demos',
      demoId,
      `Updated ${demo.title} (${body.status || demo.status})`,
    );

    const updated = await demoQuery(ddb).where(eq(schema.technicalDemos.id, demoId)).get();
    const ids: string[] = JSON.parse(updated!.d.attendeeIds || '[]');
    return ok(c, toDemoDTO(updated!.d, updated!.presenterName, await attendeeNames(ddb, ids)));
  });

  return app;
}
