import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { generateId } from '../lib/crypto';
import { sanitize, isSafeUrl } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize, isAdmin } from '../middleware/rbac';
import { enqueueNotifications } from '../services/notifications';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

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

function toCrDTO(r: Record<string, unknown>) {
  return {
    id: r.id, title: r.title, description: r.description ?? '',
    category: r.category ?? '', priority: r.priority, status: r.status,
    requestedByName: r.requested_by_name ?? '',
    assignedTo: r.assigned_to || null,
    assignedToName: r.assigned_to_name || null,
    devNotes: r.dev_notes ?? '', qaNotes: r.qa_notes ?? '',
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function toDemoDTO(d: Record<string, unknown>) {
  const ids: string[] = JSON.parse((d.attendee_ids as string) || '[]');
  return {
    id: d.id, title: d.title,
    presenterId: d.presenter_id, presenterName: d.presenter_name ?? '',
    startUtc: d.start_utc, endUtc: d.end_utc,
    meetingLink: d.meeting_link ?? '',
    attendeeIds: ids, attendeeNames: JSON.parse((d.attendee_names as string) || '[]'),
    status: d.status, summaryNotes: d.summary_notes ?? '',
    calendarSyncStatus: d.calendar_sync_status ?? 'NOT_STARTED',
  };
}

export function opsRoutes() {
  const app = new Hono<HonoEnv>();

  // --- Change Requests ---

  app.get('/change-requests', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.cr_manage');
    const db = c.env.DB;

    const rows = await db.prepare(
      `SELECT cr.*, ru.full_name as requested_by_name, au.full_name as assigned_to_name
       FROM change_requests cr
       LEFT JOIN users ru ON cr.requested_by = ru.id
       LEFT JOIN users au ON cr.assigned_to = au.id
       ORDER BY cr.created_at DESC`
    ).all();
    return ok(c, rows.results.map(toCrDTO));
  });

  app.post('/change-requests', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.cr_manage');
    const db = c.env.DB;
    const body = await c.req.json();

    const title = sanitize(body.title, 100);
    const description = sanitize(body.description, 4000);
    if (title.length < 3 || description.length < 5) throw new AppError('VALIDATION_ERROR', 'Add a title and a short description.');
    if (!PRIORITIES.includes(body.priority)) throw new AppError('VALIDATION_ERROR', 'Choose a priority from P0 to P3.');

    const id = generateId('crq');
    const now = new Date().toISOString();
    await db.prepare(
      `INSERT INTO change_requests (id, title, description, category, priority, status, requested_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'PROPOSED', ?, ?, ?)`
    ).bind(id, title, description, sanitize(body.category, 100) || 'General', body.priority, actor.id, now, now).run();

    await appendAudit(db, actor, 'changeRequests.create', 'change_requests', id, `${body.priority} ${title}`);

    const created = await db.prepare(
      `SELECT cr.*, ru.full_name as requested_by_name, au.full_name as assigned_to_name
       FROM change_requests cr LEFT JOIN users ru ON cr.requested_by = ru.id LEFT JOIN users au ON cr.assigned_to = au.id WHERE cr.id = ?`
    ).bind(id).first();
    return ok(c, toCrDTO(created!), 201);
  });

  app.patch('/change-requests/:id', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.cr_manage');
    const db = c.env.DB;
    const crId = c.req.param('id');
    const body = await c.req.json();

    const cr = await db.prepare('SELECT * FROM change_requests WHERE id = ?').bind(crId).first();
    if (!cr) throw new AppError('NOT_FOUND', 'Change request not found.');

    const updates: string[] = [];
    const binds: unknown[] = [];

    if (body.status !== undefined && body.status !== cr.status) {
      const allowed = CR_TRANSITIONS[cr.status as string] || [];
      if (!allowed.includes(body.status)) throw new AppError('CONFLICT', `Cannot go from ${cr.status} to ${body.status}.`);
      updates.push('status = ?'); binds.push(body.status);
    }
    if (body.priority !== undefined) {
      if (!PRIORITIES.includes(body.priority)) throw new AppError('VALIDATION_ERROR', 'Choose a priority from P0 to P3.');
      updates.push('priority = ?'); binds.push(body.priority);
    }
    if (body.assignedTo !== undefined) {
      if (body.assignedTo) {
        const staff = await db.prepare("SELECT id FROM users WHERE id = ? AND status = 'ACTIVE' AND role != 'CANDIDATE'").bind(body.assignedTo).first();
        if (!staff) throw new AppError('VALIDATION_ERROR', 'Assign an active team member.');
      }
      updates.push('assigned_to = ?'); binds.push(body.assignedTo || null);
    }
    if (body.devNotes !== undefined) { updates.push('dev_notes = ?'); binds.push(sanitize(body.devNotes, 4000)); }
    if (body.qaNotes !== undefined) { updates.push('qa_notes = ?'); binds.push(sanitize(body.qaNotes, 4000)); }

    if (updates.length) {
      updates.push('updated_at = ?'); binds.push(new Date().toISOString());
      binds.push(crId);
      await db.prepare(`UPDATE change_requests SET ${updates.join(', ')} WHERE id = ?`).bind(...binds).run();
    }

    const summary = body.status && body.status !== cr.status ? `${cr.status} → ${body.status}` : 'Updated details';
    await appendAudit(db, actor, 'changeRequests.update', 'change_requests', crId, summary);

    const updated = await db.prepare(
      `SELECT cr.*, ru.full_name as requested_by_name, au.full_name as assigned_to_name
       FROM change_requests cr LEFT JOIN users ru ON cr.requested_by = ru.id LEFT JOIN users au ON cr.assigned_to = au.id WHERE cr.id = ?`
    ).bind(crId).first();
    return ok(c, toCrDTO(updated!));
  });

  // --- Demos ---

  app.get('/demos', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.demos_manage');
    const db = c.env.DB;
    const admin = isAdmin(actor.role);

    const rows = await db.prepare(
      `SELECT d.*, u.full_name as presenter_name FROM technical_demos d LEFT JOIN users u ON d.presenter_id = u.id ORDER BY d.start_utc DESC`
    ).all();

    const enriched = [];
    for (const d of rows.results) {
      const ids: string[] = JSON.parse((d.attendee_ids as string) || '[]');
      if (!admin && d.presenter_id !== actor.id && !ids.includes(actor.id)) continue;
      const names: string[] = [];
      for (const id of ids) {
        const u = await db.prepare('SELECT full_name FROM users WHERE id = ?').bind(id).first();
        names.push(u ? u.full_name as string : 'Unknown');
      }
      enriched.push({
        ...d,
        attendee_names: JSON.stringify(names),
      });
    }
    return ok(c, enriched.map(toDemoDTO));
  });

  app.post('/demos', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.cr_manage');
    const db = c.env.DB;
    const body = await c.req.json();

    const title = sanitize(body.title, 100);
    if (title.length < 3) throw new AppError('VALIDATION_ERROR', 'Add a title for the demo.');
    const start = new Date(body.startUtc).getTime();
    const end = new Date(body.endUtc).getTime();
    if (isNaN(start) || isNaN(end) || end <= start) throw new AppError('VALIDATION_ERROR', 'The end time must be after the start time.');
    if (start <= Date.now()) throw new AppError('VALIDATION_ERROR', 'Schedule the demo in the future.');
    const link = sanitize(body.meetingLink, 500);
    if (link && !isSafeUrl(link)) throw new AppError('VALIDATION_ERROR', 'The meeting link must start with http:// or https://.');

    const presenter = await db.prepare("SELECT * FROM users WHERE id = ? AND status = 'ACTIVE' AND role != 'CANDIDATE'").bind(body.presenterId).first();
    if (!presenter) throw new AppError('VALIDATION_ERROR', 'Choose an active presenter.');

    const attendeeIds: string[] = (Array.isArray(body.attendeeIds) ? body.attendeeIds : [])
      .map(String)
      .filter((id: string, i: number, all: string[]) => id !== presenter.id && all.indexOf(id) === i);

    for (const id of attendeeIds) {
      const staff = await db.prepare("SELECT id FROM users WHERE id = ? AND status = 'ACTIVE' AND role != 'CANDIDATE'").bind(id).first();
      if (!staff) throw new AppError('VALIDATION_ERROR', 'Attendees must be active team members.');
    }

    const id = generateId('dmo');
    const now = new Date().toISOString();
    await db.prepare(
      `INSERT INTO technical_demos (id, title, presenter_id, start_utc, end_utc, meeting_link, attendee_ids, status, summary_notes, calendar_sync_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'SCHEDULED', '', 'PENDING', ?, ?)`
    ).bind(id, title, presenter.id, new Date(start).toISOString(), new Date(end).toISOString(), link, JSON.stringify(attendeeIds), now, now).run();

    await enqueueNotifications(db, [
      { channel: 'CALENDAR', template: 'demo.upsert', entityId: id, revision: 1, email: presenter.email as string },
    ]);
    await appendAudit(db, actor, 'demos.create', 'technical_demos', id, `Scheduled ${title}`);

    const created = await db.prepare('SELECT d.*, u.full_name as presenter_name FROM technical_demos d LEFT JOIN users u ON d.presenter_id = u.id WHERE d.id = ?').bind(id).first();
    const names: string[] = [];
    for (const aid of attendeeIds) {
      const u = await db.prepare('SELECT full_name FROM users WHERE id = ?').bind(aid).first();
      names.push(u ? u.full_name as string : 'Unknown');
    }
    return ok(c, toDemoDTO({ ...created!, attendee_names: JSON.stringify(names) }), 201);
  });

  app.patch('/demos/:id', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.cr_manage');
    const db = c.env.DB;
    const demoId = c.req.param('id');
    const body = await c.req.json();

    const demo = await db.prepare('SELECT * FROM technical_demos WHERE id = ?').bind(demoId).first();
    if (!demo) throw new AppError('NOT_FOUND', 'Demo not found.');

    const updates: string[] = [];
    const binds: unknown[] = [];

    if (body.status !== undefined) {
      if (!['COMPLETED', 'CANCELLED'].includes(body.status)) throw new AppError('VALIDATION_ERROR', 'Demos can be completed or cancelled.');
      if (demo.status !== 'SCHEDULED') throw new AppError('CONFLICT', 'This demo is already closed.');
      updates.push('status = ?'); binds.push(body.status);
    }
    if (body.summaryNotes !== undefined) { updates.push('summary_notes = ?'); binds.push(sanitize(body.summaryNotes, 4000)); }

    if (updates.length) {
      updates.push('updated_at = ?'); binds.push(new Date().toISOString());
      binds.push(demoId);
      await db.prepare(`UPDATE technical_demos SET ${updates.join(', ')} WHERE id = ?`).bind(...binds).run();
    }

    if (body.status === 'CANCELLED') {
      const presenter = await db.prepare('SELECT email FROM users WHERE id = ?').bind(demo.presenter_id).first();
      if (presenter) {
        await enqueueNotifications(db, [
          { channel: 'CALENDAR', template: 'demo.delete', entityId: demoId, email: presenter.email as string },
        ]);
      }
    }

    await appendAudit(db, actor, 'demos.update', 'technical_demos', demoId, `Updated ${demo.title} (${body.status || demo.status})`);

    const updated = await db.prepare('SELECT d.*, u.full_name as presenter_name FROM technical_demos d LEFT JOIN users u ON d.presenter_id = u.id WHERE d.id = ?').bind(demoId).first();
    const ids: string[] = JSON.parse((updated!.attendee_ids as string) || '[]');
    const names: string[] = [];
    for (const aid of ids) {
      const u = await db.prepare('SELECT full_name FROM users WHERE id = ?').bind(aid).first();
      names.push(u ? u.full_name as string : 'Unknown');
    }
    return ok(c, toDemoDTO({ ...updated!, attendee_names: JSON.stringify(names) }));
  });

  return app;
}
