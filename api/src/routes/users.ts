import { Hono } from 'hono';
import { eq, and, like, or, desc, sql } from 'drizzle-orm';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { generateId } from '../lib/crypto';
import { normalizeEmail, isValidEmail, sanitize } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize, isAdmin } from '../middleware/rbac';
import { enqueueNotifications } from '../services/notifications';
import { isInterviewerAssignedToCandidate, loadProfileRow, toProfileDTO } from '../services/profiles';
import { getDb } from '../db/drizzle';
import * as schema from '../db/schema';
import type { Role, UserStatus } from '../../../shared/types';
import { isValidTimeZone } from '../../../shared/profile';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

const VALID_ROLES: Role[] = ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'];
const DEFAULT_TIMEZONE = 'Asia/Kolkata';

function toUserDTO(u: typeof schema.users.$inferSelect) {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    role: u.role,
    emailVerified: !!u.emailVerified,
    status: u.status,
    timezone: u.timezone,
    lastLoginAt: u.lastLoginAt || null,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

export function usersRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);

    const role = c.req.query('role') || '';
    const status = c.req.query('status') || '';
    const search = (c.req.query('search') || '').toLowerCase();

    const conditions = [];
    if (role && role !== 'ALL') conditions.push(eq(schema.users.role, role as Role));
    if (status && status !== 'ALL') conditions.push(eq(schema.users.status, status as UserStatus));
    if (search)
      conditions.push(
        or(
          like(sql`LOWER(${schema.users.email})`, `%${search}%`),
          like(sql`LOWER(${schema.users.fullName})`, `%${search}%`),
        ),
      );

    const rows = await db
      .select()
      .from(schema.users)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(schema.users.createdAt))
      .limit(500)
      .all();
    return ok(c, rows.map(toUserDTO));
  });

  app.post('/invite', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const body = await readJsonObject(c);

    const email = normalizeEmail(body.email ?? '');
    const fullName = sanitize(body.fullName, 100);
    const role = sanitize(body.role, 20) as Role;

    if (!isValidEmail(email) || fullName.length < 2 || !VALID_ROLES.includes(role)) {
      throw new AppError('VALIDATION_ERROR', 'Provide valid email, name, and role.');
    }
    if (actor.role === 'CO_FOUNDER' && role === 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only a Founder can invite another Founder.');
    }

    const existing = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, email))
      .get();
    if (existing) throw new AppError('CONFLICT', 'A user with this email already exists.');

    const userId = generateId('usr');
    const now = new Date().toISOString();
    const tz = sanitize(body.timezone || DEFAULT_TIMEZONE, 64);
    if (!isValidTimeZone(tz))
      throw new AppError('VALIDATION_ERROR', 'Timezone must be a valid IANA zone, e.g. Asia/Kolkata.');

    await db
      .insert(schema.users)
      .values({
        id: userId,
        email,
        fullName,
        role,
        emailVerified: false,
        status: 'INVITED',
        timezone: tz,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    await appendAudit(db, actor, 'users.invite', 'user', userId, `Invited ${email} as ${role}`, { email, role });
    await enqueueNotifications(db, [{ channel: 'EMAIL', template: 'user.invited', entityId: userId, email }]);

    const created = await db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
    return ok(c, toUserDTO(created!), 201);
  });

  app.patch('/:id/role', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const targetId = c.req.param('id');
    const body = await readJsonObject(c);
    const nextRole = sanitize(body.role, 20) as Role;

    if (!VALID_ROLES.includes(nextRole)) throw new AppError('VALIDATION_ERROR', 'Invalid role.');

    const target = await db.select().from(schema.users).where(eq(schema.users.id, targetId)).get();
    if (!target) throw new AppError('NOT_FOUND', 'User not found.');

    if (target.role === 'FOUNDER' && actor.role !== 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only the Founder can change another Founder.');
    }
    if (target.role === 'FOUNDER' && nextRole !== 'FOUNDER') {
      const founderCount = await db.get<{ cnt: number }>(
        sql`SELECT COUNT(*) as cnt FROM users WHERE role = 'FOUNDER' AND status = 'ACTIVE'`,
      );
      if (founderCount && founderCount.cnt <= 1)
        throw new AppError('CONFLICT', 'Cannot demote the only active Founder.');
    }
    if (targetId === actor.id) {
      throw new AppError('FORBIDDEN', 'You cannot change your own role. Ask another administrator.');
    }
    if (actor.role === 'CO_FOUNDER' && nextRole === 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only a Founder can promote to Founder.');
    }

    const now = new Date().toISOString();
    await db.update(schema.users).set({ role: nextRole, updatedAt: now }).where(eq(schema.users.id, targetId)).run();
    await appendAudit(db, actor, 'users.updateRole', 'user', targetId, `Changed ${target.email} role to ${nextRole}`, {
      fromRole: target.role,
      toRole: nextRole,
    });

    const updated = await db.select().from(schema.users).where(eq(schema.users.id, targetId)).get();
    return ok(c, toUserDTO(updated!));
  });

  app.patch('/:id/status', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const targetId = c.req.param('id');
    const body = await readJsonObject(c);
    const nextStatus = sanitize(body.status, 20);

    if (nextStatus !== 'ACTIVE' && nextStatus !== 'SUSPENDED') {
      throw new AppError('VALIDATION_ERROR', 'Status must be ACTIVE or SUSPENDED.');
    }

    const target = await db.select().from(schema.users).where(eq(schema.users.id, targetId)).get();
    if (!target) throw new AppError('NOT_FOUND', 'User not found.');

    if (target.role === 'FOUNDER' && actor.role !== 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only the Founder can change a Founder.');
    }
    if (target.role === 'FOUNDER' && nextStatus === 'SUSPENDED') {
      const founderCount = await db.get<{ cnt: number }>(
        sql`SELECT COUNT(*) as cnt FROM users WHERE role = 'FOUNDER' AND status = 'ACTIVE'`,
      );
      if (founderCount && founderCount.cnt <= 1)
        throw new AppError('CONFLICT', 'Cannot suspend the only active Founder.');
    }
    if (targetId === actor.id) {
      throw new AppError('FORBIDDEN', 'You cannot change your own account status. Ask another administrator.');
    }

    const now = new Date().toISOString();
    await db
      .update(schema.users)
      .set({ status: nextStatus, updatedAt: now })
      .where(eq(schema.users.id, targetId))
      .run();

    if (nextStatus === 'SUSPENDED') {
      await db
        .update(schema.sessions)
        .set({ revokedAt: now })
        .where(and(eq(schema.sessions.userId, targetId), sql`revoked_at IS NULL`))
        .run();
    }

    await appendAudit(
      db,
      actor,
      'users.updateStatus',
      'user',
      targetId,
      `Changed ${target.email} status to ${nextStatus}`,
      { status: nextStatus },
    );

    const updated = await db.select().from(schema.users).where(eq(schema.users.id, targetId)).get();
    return ok(c, toUserDTO(updated!));
  });

  app.post('/transfer-ownership', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ownership.manage');
    const db = getDb(c.env.DB);
    const body = await readJsonObject(c);

    const targetUserId = typeof body.targetUserId === 'string' ? body.targetUserId : '';
    if (!targetUserId) throw new AppError('VALIDATION_ERROR', 'Choose the user to transfer ownership to.');
    const target = await db.select().from(schema.users).where(eq(schema.users.id, targetUserId)).get();
    if (!target) throw new AppError('NOT_FOUND', 'Target user not found.');
    if (target.status !== 'ACTIVE') throw new AppError('VALIDATION_ERROR', 'Target user must be active.');
    if (target.role === 'CANDIDATE')
      throw new AppError('VALIDATION_ERROR', 'Cannot transfer ownership to a candidate.');

    if (normalizeEmail(body.confirmEmail ?? '') !== normalizeEmail(target.email)) {
      throw new AppError('VALIDATION_ERROR', 'Confirmation email does not match.');
    }

    const now = new Date().toISOString();
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET role = 'CO_FOUNDER', updated_at = ? WHERE id = ?").bind(now, actor.id),
      c.env.DB.prepare("UPDATE users SET role = 'FOUNDER', updated_at = ? WHERE id = ?").bind(now, target.id),
    ]);

    await appendAudit(db, actor, 'ownership.transfer', 'user', target.id, `Transferred ownership to ${target.email}`, {
      previousOwnerId: actor.id,
      newOwnerId: target.id,
    });

    const prevOwner = await db.select().from(schema.users).where(eq(schema.users.id, actor.id)).get();
    const newOwner = await db.select().from(schema.users).where(eq(schema.users.id, target.id)).get();
    return ok(c, { previousOwner: toUserDTO(prevOwner!), newOwner: toUserDTO(newOwner!) });
  });

  app.patch('/profile', async (c) => {
    const actor = c.get('actor');
    const db = getDb(c.env.DB);
    const body = await readJsonObject(c);

    const fullName = sanitize(body.fullName, 100);
    if (fullName.length < 2) throw new AppError('VALIDATION_ERROR', 'Full name must be at least 2 characters.');
    let timezone: string;
    if (body.timezone) {
      timezone = sanitize(body.timezone, 64);
      if (!isValidTimeZone(timezone))
        throw new AppError('VALIDATION_ERROR', 'Timezone must be a valid IANA zone, e.g. Asia/Kolkata.');
    } else {
      // Not changing it: keep the stored zone, but repair one that older data left invalid.
      timezone = isValidTimeZone(actor.timezone) ? actor.timezone : DEFAULT_TIMEZONE;
    }

    const now = new Date().toISOString();
    await db
      .update(schema.users)
      .set({ fullName, timezone, updatedAt: now })
      .where(eq(schema.users.id, actor.id))
      .run();
    await appendAudit(db, actor, 'profile.updateSelf', 'user', actor.id, 'Updated own profile details');

    const updated = await db.select().from(schema.users).where(eq(schema.users.id, actor.id)).get();
    return ok(c, toUserDTO(updated!));
  });

  /**
   * Read-only profile of another user. Founders/co-founders may read anyone; interviewers only
   * candidates they are assigned to; candidates nobody but themselves (GET /api/me/profile).
   * The phone number is shown to founders/co-founders (and the owner) only.
   */
  app.get('/:id/profile', async (c) => {
    const actor = c.get('actor');
    const db = getDb(c.env.DB);
    const targetId = c.req.param('id');
    const admin = isAdmin(actor.role);
    const self = actor.id === targetId;

    if (!admin && !self && actor.role !== 'INTERVIEWER') {
      throw new AppError('FORBIDDEN', 'You do not have permission for this action.');
    }
    const target = await db.select().from(schema.users).where(eq(schema.users.id, targetId)).get();
    if (!admin && !self) {
      // Same answer whether the user is missing or simply not theirs, so ids can't be probed.
      const allowed =
        !!target && target.role === 'CANDIDATE' && (await isInterviewerAssignedToCandidate(db, actor.id, target.id));
      if (!allowed) throw new AppError('FORBIDDEN', 'You can only view candidates assigned to you.');
    }
    if (!target) throw new AppError('NOT_FOUND', 'User not found.');

    return ok(c, toProfileDTO(target, await loadProfileRow(db, target.id), admin || self));
  });

  app.get('/audit', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'audit.view');
    const db = getDb(c.env.DB);

    const rows = await db
      .select({
        id: schema.auditLogs.id,
        timestampUtc: schema.auditLogs.timestampUtc,
        actorId: schema.auditLogs.actorId,
        actorRole: schema.auditLogs.actorRole,
        action: schema.auditLogs.action,
        entityType: schema.auditLogs.entityType,
        entityId: schema.auditLogs.entityId,
        summary: schema.auditLogs.summary,
      })
      .from(schema.auditLogs)
      .orderBy(desc(schema.auditLogs.timestampUtc))
      .limit(200)
      .all();

    return ok(c, rows);
  });

  return app;
}
