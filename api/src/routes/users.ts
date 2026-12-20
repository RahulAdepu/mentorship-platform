import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { generateId } from '../lib/crypto';
import { normalizeEmail, isValidEmail, sanitize } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize } from '../middleware/rbac';
import { enqueueNotifications } from '../services/notifications';
import type { Role } from '../../../shared/types';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

const VALID_ROLES: Role[] = ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'];

function toUserDTO(u: Record<string, unknown>) {
  return {
    id: u.id as string,
    email: u.email as string,
    fullName: u.full_name as string,
    role: u.role as string,
    emailVerified: !!(u.email_verified),
    status: u.status as string,
    timezone: u.timezone as string,
    lastLoginAt: (u.last_login_at as string) || null,
    createdAt: u.created_at as string,
    updatedAt: u.updated_at as string,
  };
}

export function usersRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = c.env.DB;

    const role = c.req.query('role') || '';
    const status = c.req.query('status') || '';
    const search = (c.req.query('search') || '').toLowerCase();

    let sql = 'SELECT * FROM users WHERE 1=1';
    const binds: unknown[] = [];

    if (role && role !== 'ALL') { sql += ' AND role = ?'; binds.push(role); }
    if (status && status !== 'ALL') { sql += ' AND status = ?'; binds.push(status); }
    if (search) { sql += ' AND (LOWER(email) LIKE ? OR LOWER(full_name) LIKE ?)'; binds.push(`%${search}%`, `%${search}%`); }

    sql += ' ORDER BY created_at DESC LIMIT 500';
    const rows = await db.prepare(sql).bind(...binds).all();
    return ok(c, rows.results.map(toUserDTO));
  });

  app.post('/invite', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = c.env.DB;
    const body = await c.req.json();

    const email = normalizeEmail(body.email ?? '');
    const fullName = sanitize(body.fullName, 100);
    const role = sanitize(body.role, 20) as Role;

    if (!isValidEmail(email) || fullName.length < 2 || !VALID_ROLES.includes(role)) {
      throw new AppError('VALIDATION_ERROR', 'Provide valid email, name, and role.');
    }
    if (actor.role === 'CO_FOUNDER' && role === 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only a Founder can invite another Founder.');
    }

    const existing = await db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
    if (existing) throw new AppError('CONFLICT', 'A user with this email already exists.');

    const userId = generateId('usr');
    const now = new Date().toISOString();
    const tz = sanitize(body.timezone || 'Asia/Kolkata', 64);

    await db.prepare(
      `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 'INVITED', ?, ?, ?)`
    ).bind(userId, email, fullName, role, tz, now, now).run();

    await appendAudit(db, actor, 'users.invite', 'user', userId, `Invited ${email} as ${role}`, { email, role });
    await enqueueNotifications(db, [{ channel: 'EMAIL', template: 'user.invited', entityId: userId, email }]);

    const created = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
    return ok(c, toUserDTO(created!), 201);
  });

  app.patch('/:id/role', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = c.env.DB;
    const targetId = c.req.param('id');
    const body = await c.req.json();
    const nextRole = sanitize(body.role, 20) as Role;

    if (!VALID_ROLES.includes(nextRole)) throw new AppError('VALIDATION_ERROR', 'Invalid role.');

    const target = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
    if (!target) throw new AppError('NOT_FOUND', 'User not found.');

    if (target.role === 'FOUNDER' && actor.role !== 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only the Founder can change another Founder.');
    }
    if (target.role === 'FOUNDER' && nextRole !== 'FOUNDER') {
      const founderCount = await db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'FOUNDER' AND status = 'ACTIVE'").first() as { cnt: number };
      if (founderCount.cnt <= 1) throw new AppError('CONFLICT', 'Cannot demote the only active Founder.');
    }
    if (actor.role === 'CO_FOUNDER' && nextRole === 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only a Founder can promote to Founder.');
    }

    const now = new Date().toISOString();
    await db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').bind(nextRole, now, targetId).run();
    await appendAudit(db, actor, 'users.updateRole', 'user', targetId, `Changed ${target.email} role to ${nextRole}`, { fromRole: target.role, toRole: nextRole });

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
    return ok(c, toUserDTO(updated!));
  });

  app.patch('/:id/status', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = c.env.DB;
    const targetId = c.req.param('id');
    const body = await c.req.json();
    const nextStatus = sanitize(body.status, 20);

    if (nextStatus !== 'ACTIVE' && nextStatus !== 'SUSPENDED') {
      throw new AppError('VALIDATION_ERROR', 'Status must be ACTIVE or SUSPENDED.');
    }

    const target = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
    if (!target) throw new AppError('NOT_FOUND', 'User not found.');

    if (target.role === 'FOUNDER' && actor.role !== 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only the Founder can change a Founder.');
    }
    if (target.role === 'FOUNDER' && nextStatus === 'SUSPENDED') {
      const founderCount = await db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'FOUNDER' AND status = 'ACTIVE'").first() as { cnt: number };
      if (founderCount.cnt <= 1) throw new AppError('CONFLICT', 'Cannot suspend the only active Founder.');
    }

    const now = new Date().toISOString();
    await db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?').bind(nextStatus, now, targetId).run();

    if (nextStatus === 'SUSPENDED') {
      await db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").bind(now, targetId).run();
    }

    await appendAudit(db, actor, 'users.updateStatus', 'user', targetId, `Changed ${target.email} status to ${nextStatus}`, { status: nextStatus });

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
    return ok(c, toUserDTO(updated!));
  });

  app.post('/transfer-ownership', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ownership.manage');
    const db = c.env.DB;
    const body = await c.req.json();

    const target = await db.prepare('SELECT * FROM users WHERE id = ?').bind(body.targetUserId).first();
    if (!target) throw new AppError('NOT_FOUND', 'Target user not found.');
    if (target.status !== 'ACTIVE') throw new AppError('VALIDATION_ERROR', 'Target user must be active.');
    if (target.role === 'CANDIDATE') throw new AppError('VALIDATION_ERROR', 'Cannot transfer ownership to a candidate.');

    if (normalizeEmail(body.confirmEmail ?? '') !== normalizeEmail(target.email as string)) {
      throw new AppError('VALIDATION_ERROR', 'Confirmation email does not match.');
    }

    const now = new Date().toISOString();
    await db.batch([
      db.prepare("UPDATE users SET role = 'CO_FOUNDER', updated_at = ? WHERE id = ?").bind(now, actor.id),
      db.prepare("UPDATE users SET role = 'FOUNDER', updated_at = ? WHERE id = ?").bind(now, target.id),
    ]);

    await appendAudit(db, actor, 'ownership.transfer', 'user', target.id as string, `Transferred ownership to ${target.email}`, { previousOwnerId: actor.id, newOwnerId: target.id });

    const prevOwner = await db.prepare('SELECT * FROM users WHERE id = ?').bind(actor.id).first();
    const newOwner = await db.prepare('SELECT * FROM users WHERE id = ?').bind(target.id).first();
    return ok(c, { previousOwner: toUserDTO(prevOwner!), newOwner: toUserDTO(newOwner!) });
  });

  app.patch('/profile', async (c) => {
    const actor = c.get('actor');
    const db = c.env.DB;
    const body = await c.req.json();

    const fullName = sanitize(body.fullName, 100);
    const timezone = sanitize(body.timezone || actor.timezone, 64);
    if (fullName.length < 2) throw new AppError('VALIDATION_ERROR', 'Full name must be at least 2 characters.');

    const now = new Date().toISOString();
    await db.prepare('UPDATE users SET full_name = ?, timezone = ?, updated_at = ? WHERE id = ?').bind(fullName, timezone, now, actor.id).run();
    await appendAudit(db, actor, 'profile.updateSelf', 'user', actor.id, 'Updated own profile details');

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(actor.id).first();
    return ok(c, toUserDTO(updated!));
  });

  app.get('/audit', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'audit.view');
    const db = c.env.DB;

    const rows = await db.prepare(
      'SELECT id, timestamp_utc, actor_id, actor_role, action, entity_type, entity_id, summary FROM audit_logs ORDER BY timestamp_utc DESC LIMIT 200'
    ).all();

    return ok(c, rows.results.map(e => ({
      id: e.id as string,
      timestampUtc: e.timestamp_utc as string,
      actorId: e.actor_id as string,
      actorRole: e.actor_role as string,
      action: e.action as string,
      entityType: e.entity_type as string,
      entityId: e.entity_id as string,
      summary: e.summary as string,
    })));
  });

  return app;
}
