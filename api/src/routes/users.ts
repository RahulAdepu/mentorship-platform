import { Hono } from 'hono';
import { eq, and, or, desc, asc, sql, type SQL } from 'drizzle-orm';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { generateId } from '../lib/crypto';
import { normalizeEmail, sanitize } from '../lib/validate';
import { ok } from '../lib/response';
import { toUserDTO } from '../lib/user-dto';
import { appendAudit, auditStatement } from '../db/audit';
import { listAuditPage } from '../services/audit-query';
import { authorize, isAdmin } from '../middleware/rbac';
import { enqueueNotifications, notificationStatements } from '../services/notifications';
import { isInterviewerAssignedToCandidate, loadProfileRow, toProfileDTO } from '../services/profiles';
import { getDb, type DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';
import type { Role, UserStatus } from '../../../shared/types';
import { isSameTimeZone, isValidTimeZone } from '../../../shared/datetime';
import { BULK_INVITE_MAX, ROLES, validateEmailAddress, validatePersonName } from '../../../shared/identity';
import { mergeRoutes } from './merge';
import { aliasOwner, aliasTakenMessage, listAliases } from '../services/email-aliases';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };
type UserRow = typeof schema.users.$inferSelect;

const STATUSES: UserStatus[] = ['ACTIVE', 'INVITED', 'SUSPENDED'];
const DEFAULT_TIMEZONE = 'Asia/Kolkata';
/** A second invite email to the same person within this window is refused (mail-bomb guard). */
export const INVITE_RESEND_COOLDOWN_MS = 60_000;
const ROLE_LABEL: Record<Role, string> = {
  FOUNDER: 'Founder',
  CO_FOUNDER: 'Co-Founder',
  INTERVIEWER: 'Interviewer',
  CANDIDATE: 'Candidate',
};
const STATUS_LABEL: Record<UserStatus, string> = { ACTIVE: 'active', INVITED: 'invited', SUSPENDED: 'suspended' };

const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

/** SQLite LIKE pattern for "contains", with %, _ and \ in the user's text matched literally. */
function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

async function findUser(db: DrizzleDb, id: string): Promise<UserRow> {
  const user = await db.select().from(schema.users).where(eq(schema.users.id, id)).get();
  if (!user) throw new AppError('NOT_FOUND', 'User not found.');
  return user;
}

async function findByEmail(db: DrizzleDb, email: string): Promise<UserRow | undefined> {
  // users.email is UNIQUE COLLATE NOCASE and stored canonical (lower case), so this is case-insensitive.
  return db.select().from(schema.users).where(eq(schema.users.email, email)).get();
}

/** "x@y.com already has an account (Active Candidate)." â€” the 409 text for an existing address. */
function existsMessage(u: UserRow): string {
  return `${u.email} already has an account (${STATUS_LABEL[u.status]} ${ROLE_LABEL[u.role]}).`;
}

async function countOtherActiveFounders(db: DrizzleDb, excludeId: string): Promise<number> {
  const row = await db.get<{ cnt: number }>(
    sql`SELECT COUNT(*) AS cnt FROM users WHERE role = 'FOUNDER' AND status = 'ACTIVE' AND id != ${excludeId}`,
  );
  return row?.cnt ?? 0;
}

/**
 * The rules every admin change to another account follows (server-enforced; the UI mirrors them):
 * only a Founder may change a Founder; the last active Founder can't be demoted, suspended or
 * removed; nobody changes their own role, status or email here.
 */
async function assertCanChange(
  db: DrizzleDb,
  actor: ActorInfo,
  target: UserRow,
  change: { losesFounder?: boolean; selfMessage: string },
): Promise<void> {
  assertNotMerged(target);
  if (target.role === 'FOUNDER' && actor.role !== 'FOUNDER') {
    throw new AppError('FORBIDDEN', 'Only a Founder can change a Founder account.');
  }
  if (change.losesFounder && target.role === 'FOUNDER' && target.status === 'ACTIVE') {
    if ((await countOtherActiveFounders(db, target.id)) < 1) {
      throw new AppError(
        'CONFLICT',
        'This is the only active Founder. Transfer ownership or add another Founder first.',
      );
    }
  }
  if (target.id === actor.id) throw new AppError('FORBIDDEN', change.selfMessage);
}

/** A merged-away account is history only (docs/ACCOUNT_MERGE.md): no role, status, email or invite changes. */
function assertNotMerged(target: UserRow): void {
  if (target.mergedIntoId) {
    throw new AppError('CONFLICT', 'This account was merged into another account and can no longer be changed.');
  }
}

/** 409 when an address is another account's sign-in alias (from a merge). */
async function assertNotAlias(db: DrizzleDb, email: string): Promise<void> {
  const owner = await aliasOwner(db, email);
  if (owner) throw new AppError('CONFLICT', aliasTakenMessage(email, owner));
}

/** Atomic guard for UPDATEs that could remove the last active Founder (two admins at once). */
const keepsAFounder = (targetId: string) =>
  sql`(role != 'FOUNDER' OR status != 'ACTIVE' OR (SELECT COUNT(*) FROM users WHERE role = 'FOUNDER' AND status = 'ACTIVE' AND id != ${targetId}) >= 1)`;

async function upcomingBookingCount(db: DrizzleDb, userId: string, nowIso: string): Promise<number> {
  const row = await db.get<{ cnt: number }>(sql`
    SELECT COUNT(*) AS cnt FROM bookings b JOIN interview_slots s ON s.id = b.slot_id
    WHERE b.status = 'CONFIRMED' AND (b.candidate_id = ${userId} OR b.interviewer_id = ${userId})
      AND s.start_utc > ${nowIso}`);
  return row?.cnt ?? 0;
}

async function lastInviteAt(db: DrizzleDb, email: string): Promise<string | null> {
  const row = await db.get<{ at: string | null }>(sql`
    SELECT MAX(created_at) AS at FROM notifications WHERE template = 'user.invited' AND recipient_email = ${email}`);
  return row?.at ?? null;
}

/** Queues a fresh invite email (a new event key each time, so a resend is not de-duplicated away). */
function inviteNotice(user: { id: string; email: string }) {
  return {
    channel: 'EMAIL' as const,
    template: 'user.invited',
    entityId: user.id,
    email: user.email,
    revision: Date.now(),
  };
}

async function resendInvite(db: DrizzleDb, actor: ActorInfo, user: UserRow, now: Date): Promise<void> {
  const last = await lastInviteAt(db, user.email);
  if (last && now.getTime() - new Date(last).getTime() < INVITE_RESEND_COOLDOWN_MS) {
    throw new AppError(
      'RATE_LIMITED',
      `An invite was sent to ${user.email} less than a minute ago. Try again shortly.`,
    );
  }
  await enqueueNotifications(db, [inviteNotice(user)]);
  await appendAudit(db, actor, 'users.resendInvite', 'user', user.id, `Re-sent the invite to ${user.email}`, {
    email: user.email,
  });
}

/** Cancels invite emails still waiting in the queue for an address (invite revoked or email changed). */
const cancelPendingInvites = (db: DrizzleDb, email: string, reason: string) =>
  db
    .update(schema.notifications)
    .set({ status: 'DEAD_LETTER', lastError: reason, updatedAt: new Date().toISOString() })
    .where(
      and(
        eq(schema.notifications.template, 'user.invited'),
        eq(schema.notifications.status, 'PENDING'),
        eq(schema.notifications.recipientEmail, email),
      ),
    );

const SORTS: Record<string, SQL[]> = {
  newest: [desc(schema.users.createdAt), asc(schema.users.id)],
  oldest: [asc(schema.users.createdAt), asc(schema.users.id)],
  name: [sql`${schema.users.fullName} COLLATE NOCASE ASC`, asc(schema.users.id)],
  email: [asc(schema.users.email)],
  lastLogin: [sql`${schema.users.lastLoginAt} IS NULL`, desc(schema.users.lastLoginAt), asc(schema.users.id)],
};

const showMerged = (c: { req: { query: (k: string) => string | undefined } }) =>
  c.req.query('showMerged') === '1' || c.req.query('showMerged') === 'true';

function listConditions(c: { req: { query: (k: string) => string | undefined } }) {
  const role = c.req.query('role') || '';
  const status = c.req.query('status') || '';
  const search = (c.req.query('search') ?? c.req.query('q') ?? '')
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/^@/, '') // usernames are shown as @name
    .slice(0, 100);
  const conditions: SQL[] = [];
  // Merged-away accounts are hidden unless asked for (?showMerged=1; docs/ACCOUNT_MERGE.md).
  if (!showMerged(c)) conditions.push(sql`${schema.users.mergedIntoId} IS NULL`);
  if (role && role !== 'ALL') {
    if (!isRole(role)) throw new AppError('VALIDATION_ERROR', 'Unknown role filter.');
    conditions.push(eq(schema.users.role, role));
  }
  if (status && status !== 'ALL') {
    if (!STATUSES.includes(status as UserStatus)) throw new AppError('VALIDATION_ERROR', 'Unknown status filter.');
    conditions.push(eq(schema.users.status, status as UserStatus));
  }
  if (search) {
    const pattern = containsPattern(search);
    conditions.push(
      or(
        sql`${schema.users.email} LIKE ${pattern} ESCAPE '\\'`,
        sql`LOWER(${schema.users.fullName}) LIKE ${pattern} ESCAPE '\\'`,
        sql`LOWER(${schema.users.username}) LIKE ${pattern} ESCAPE '\\'`,
      )!,
    );
  }
  return conditions.length ? and(...conditions) : undefined;
}

export function usersRoutes() {
  const app = new Hono<HonoEnv>();

  app.route('/merge', mergeRoutes());

  /** Flat list (newest 500) used by pickers elsewhere in the app. */
  app.get('/', async (c) => {
    authorize(c.get('actor').role, 'users.manage');
    const db = getDb(c.env.DB);
    const rows = await db
      .select()
      .from(schema.users)
      .where(listConditions(c))
      .orderBy(desc(schema.users.createdAt))
      .limit(500)
      .all();
    return ok(c, rows.map(toUserDTO));
  });

  /** Paged, sorted, filtered list for the Users page, with counts per role and status. */
  app.get('/search', async (c) => {
    authorize(c.get('actor').role, 'users.manage');
    const db = getDb(c.env.DB);
    const where = listConditions(c);
    const sortKey = c.req.query('sort') || 'newest';
    const order = SORTS[sortKey];
    if (!order) throw new AppError('VALIDATION_ERROR', 'Unknown sort.');
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(c.req.query('pageSize') || '25', 10) || 25));
    const page = Math.max(1, Number.parseInt(c.req.query('page') || '1', 10) || 1);

    const [rows, totalRow, grouped] = await Promise.all([
      db
        .select()
        .from(schema.users)
        .where(where)
        .orderBy(...order)
        .limit(pageSize)
        .offset((page - 1) * pageSize)
        .all(),
      db
        .select({ cnt: sql<number>`COUNT(*)` })
        .from(schema.users)
        .where(where)
        .get(),
      db
        .select({ role: schema.users.role, status: schema.users.status, cnt: sql<number>`COUNT(*)` })
        .from(schema.users)
        .where(showMerged(c) ? undefined : sql`${schema.users.mergedIntoId} IS NULL`)
        .groupBy(schema.users.role, schema.users.status)
        .all(),
    ]);
    const byRole = Object.fromEntries(ROLES.map((r) => [r, 0])) as Record<Role, number>;
    const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<UserStatus, number>;
    let total = 0;
    for (const g of grouped) {
      byRole[g.role] += g.cnt;
      byStatus[g.status] += g.cnt;
      total += g.cnt;
    }
    return ok(c, {
      items: rows.map(toUserDTO),
      total: totalRow?.cnt ?? 0,
      page,
      pageSize,
      counts: { total, byRole, byStatus },
    });
  });

  /**
   * Invite one person. An address that already belongs to an INVITED account re-sends that invite
   * (200, inviteResent: true; role and name are left as they are); any other existing account is a 409.
   */
  app.post('/invite', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const body = await readJsonObject(c);

    const email = validateEmailAddress(body.email);
    if (!email.ok) throw new AppError('VALIDATION_ERROR', email.message);
    const fullName = validatePersonName(body.fullName, 'Full name');
    if (!fullName.ok) throw new AppError('VALIDATION_ERROR', fullName.message);
    if (!isRole(body.role)) throw new AppError('VALIDATION_ERROR', 'Choose a role.');
    const role = body.role;
    if (actor.role === 'CO_FOUNDER' && role === 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only a Founder can invite another Founder.');
    }
    const tz = sanitize(typeof body.timezone === 'string' && body.timezone ? body.timezone : DEFAULT_TIMEZONE, 64);
    if (!isValidTimeZone(tz))
      throw new AppError('VALIDATION_ERROR', 'Timezone must be a valid IANA zone, e.g. Asia/Kolkata.');

    const existing = await findByEmail(db, email.value);
    if (!existing) await assertNotAlias(db, email.value);
    if (existing) {
      if (existing.status !== 'INVITED') throw new AppError('CONFLICT', existsMessage(existing));
      if (existing.role === 'FOUNDER' && actor.role !== 'FOUNDER')
        throw new AppError('CONFLICT', existsMessage(existing));
      await resendInvite(db, actor, existing, new Date());
      return ok(c, { ...toUserDTO(existing), inviteResent: true });
    }

    const userId = generateId('usr');
    const now = new Date().toISOString();
    try {
      await db.batch([
        db.insert(schema.users).values({
          id: userId,
          email: email.value,
          fullName: fullName.value,
          role,
          emailVerified: false,
          status: 'INVITED',
          timezone: tz,
          createdAt: now,
          updatedAt: now,
        }),
        auditStatement(db, actor, 'users.invite', 'user', userId, `Invited ${email.value} as ${role}`, {
          after: { email: email.value, fullName: fullName.value, role, status: 'INVITED' },
        }),
        ...notificationStatements(db, [inviteNotice({ id: userId, email: email.value })]),
      ]);
    } catch (err) {
      // Another admin invited the same address a moment ago (UNIQUE email).
      const raced = await findByEmail(db, email.value);
      if (raced) throw new AppError('CONFLICT', existsMessage(raced));
      throw err;
    }

    return ok(c, toUserDTO(await findUser(db, userId)), 201);
  });

  /**
   * Bulk invite: up to 200 people with one role. Each entry is validated with the single-invite
   * rules and gets its own outcome; one bad line never blocks the others.
   */
  app.post('/invite/bulk', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const body = await readJsonObject(c);
    if (!isRole(body.role)) throw new AppError('VALIDATION_ERROR', 'Choose a role.');
    const role = body.role;
    if (actor.role === 'CO_FOUNDER' && role === 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only a Founder can invite another Founder.');
    }
    if (!Array.isArray(body.invites) || body.invites.length === 0) {
      throw new AppError('VALIDATION_ERROR', 'Add at least one person to invite.');
    }
    if (body.invites.length > BULK_INVITE_MAX) {
      throw new AppError('VALIDATION_ERROR', `Invite at most ${BULK_INVITE_MAX} people at a time.`);
    }

    type Outcome = 'INVITED' | 'RESENT' | 'EXISTS' | 'INVALID';
    const results: Array<{ email: string; fullName: string; outcome: Outcome; message?: string; userId?: string }> = [];
    const seen = new Set<string>();
    const now = new Date();
    const nowIso = now.toISOString();
    for (const item of body.invites as unknown[]) {
      const rec = (item && typeof item === 'object' ? item : {}) as { email?: unknown; fullName?: unknown };
      const rawEmail = typeof rec.email === 'string' ? rec.email : '';
      const rawName = typeof rec.fullName === 'string' ? rec.fullName : '';
      const email = validateEmailAddress(rec.email);
      if (!email.ok) {
        results.push({ email: rawEmail, fullName: rawName, outcome: 'INVALID', message: email.message });
        continue;
      }
      const name = validatePersonName(rec.fullName, 'Name');
      if (!name.ok) {
        results.push({ email: email.value, fullName: rawName, outcome: 'INVALID', message: name.message });
        continue;
      }
      if (seen.has(email.value)) {
        results.push({ email: email.value, fullName: name.value, outcome: 'INVALID', message: 'Listed twice.' });
        continue;
      }
      seen.add(email.value);

      const existing = await findByEmail(db, email.value);
      if (existing) {
        if (existing.status === 'INVITED' && (existing.role !== 'FOUNDER' || actor.role === 'FOUNDER')) {
          try {
            await resendInvite(db, actor, existing, now);
            results.push({ email: email.value, fullName: existing.fullName, outcome: 'RESENT', userId: existing.id });
          } catch (err) {
            const message = err instanceof AppError ? err.message : 'Could not re-send the invite.';
            results.push({
              email: email.value,
              fullName: existing.fullName,
              outcome: 'EXISTS',
              message,
              userId: existing.id,
            });
          }
        } else {
          results.push({
            email: email.value,
            fullName: existing.fullName,
            outcome: 'EXISTS',
            message: existsMessage(existing),
            userId: existing.id,
          });
        }
        continue;
      }
      const aliasOf = await aliasOwner(db, email.value);
      if (aliasOf) {
        results.push({
          email: email.value,
          fullName: name.value,
          outcome: 'EXISTS',
          message: aliasTakenMessage(email.value, aliasOf),
          userId: aliasOf.id,
        });
        continue;
      }

      const userId = generateId('usr');
      const [inserted] = await db.batch([
        db
          .insert(schema.users)
          .values({
            id: userId,
            email: email.value,
            fullName: name.value,
            role,
            emailVerified: false,
            status: 'INVITED',
            timezone: DEFAULT_TIMEZONE,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .onConflictDoNothing(),
      ]);
      if (!inserted.meta?.changes) {
        results.push({
          email: email.value,
          fullName: name.value,
          outcome: 'EXISTS',
          message: `${email.value} already has an account.`,
        });
        continue;
      }
      await db.batch([
        auditStatement(db, actor, 'users.invite', 'user', userId, `Invited ${email.value} as ${role} (bulk)`, {
          after: { email: email.value, fullName: name.value, role, status: 'INVITED' },
          bulk: true,
        }),
        ...notificationStatements(db, [inviteNotice({ id: userId, email: email.value })]),
      ]);
      results.push({ email: email.value, fullName: name.value, outcome: 'INVITED', userId });
    }

    const count = (o: Outcome) => results.filter((r) => r.outcome === o).length;
    return ok(c, {
      results,
      invited: count('INVITED'),
      resent: count('RESENT'),
      failed: count('EXISTS') + count('INVALID'),
    });
  });

  app.post('/:id/resend-invite', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const target = await findUser(db, c.req.param('id'));
    if (target.role === 'FOUNDER' && actor.role !== 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only a Founder can change a Founder account.');
    }
    if (target.status !== 'INVITED') {
      throw new AppError(
        'CONFLICT',
        `${target.email} is ${STATUS_LABEL[target.status]}; only pending invites can be re-sent.`,
      );
    }
    await resendInvite(db, actor, target, new Date());
    return ok(c, { ...toUserDTO(target), inviteResent: true });
  });

  app.patch('/:id/role', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const targetId = c.req.param('id');
    const body = await readJsonObject(c);
    if (!isRole(body.role)) throw new AppError('VALIDATION_ERROR', 'Invalid role.');
    const nextRole = body.role;

    const target = await findUser(db, targetId);
    await assertCanChange(db, actor, target, {
      losesFounder: nextRole !== 'FOUNDER',
      selfMessage: 'You cannot change your own role. Ask another administrator.',
    });
    if (actor.role !== 'FOUNDER' && nextRole === 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only a Founder can promote to Founder.');
    }
    if (target.role === nextRole) return ok(c, toUserDTO(target)); // nothing to change

    // Takes effect on the user's next request: the auth middleware reads role from users each time.
    const now = new Date().toISOString();
    const [updated] = await db.batch([
      db
        .update(schema.users)
        .set({ role: nextRole, updatedAt: now })
        .where(and(eq(schema.users.id, targetId), keepsAFounder(targetId))),
    ]);
    if (!updated.meta?.changes) {
      throw new AppError(
        'CONFLICT',
        'This is the only active Founder. Transfer ownership or add another Founder first.',
      );
    }
    await appendAudit(
      db,
      actor,
      'users.updateRole',
      'user',
      targetId,
      `Changed ${target.email} role from ${target.role} to ${nextRole}`,
      { fromRole: target.role, toRole: nextRole, before: { role: target.role }, after: { role: nextRole } },
    );
    return ok(c, toUserDTO(await findUser(db, targetId)));
  });

  /**
   * Suspend or reactivate. Suspending revokes every session at once (and sign-in by code or Google
   * is refused while suspended); upcoming bookings are kept and reported so an admin can decide.
   * Reactivating someone who never signed in puts them back to INVITED, not ACTIVE.
   */
  app.patch('/:id/status', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const targetId = c.req.param('id');
    const body = await readJsonObject(c);
    const requested = sanitize(body.status, 20);
    if (requested !== 'ACTIVE' && requested !== 'SUSPENDED') {
      throw new AppError('VALIDATION_ERROR', 'Status must be ACTIVE or SUSPENDED.');
    }

    const target = await findUser(db, targetId);
    await assertCanChange(db, actor, target, {
      losesFounder: requested === 'SUSPENDED',
      selfMessage: 'You cannot change your own account status. Ask another administrator.',
    });

    const neverSignedIn = !target.lastLoginAt && !target.emailVerified;
    const nextStatus: UserStatus =
      requested === 'ACTIVE' && target.status === 'SUSPENDED' && neverSignedIn ? 'INVITED' : requested;
    const nowDate = new Date();
    const now = nowDate.toISOString();
    const upcomingBookings = await upcomingBookingCount(db, targetId, now);
    if (target.status === nextStatus || (requested === 'ACTIVE' && target.status === 'INVITED')) {
      return ok(c, { ...toUserDTO(target), upcomingBookings, sessionsRevoked: 0 });
    }

    const statements = [
      db
        .update(schema.users)
        .set({ status: nextStatus, updatedAt: now })
        .where(and(eq(schema.users.id, targetId), keepsAFounder(targetId))),
    ] as const;
    const [updated, revoked] =
      nextStatus === 'SUSPENDED'
        ? await db.batch([
            ...statements,
            db
              .update(schema.sessions)
              .set({ revokedAt: now })
              .where(and(eq(schema.sessions.userId, targetId), sql`revoked_at IS NULL`)),
          ])
        : await db.batch([...statements]);
    if (!updated.meta?.changes) {
      throw new AppError(
        'CONFLICT',
        'This is the only active Founder. Transfer ownership or add another Founder first.',
      );
    }
    const sessionsRevoked = revoked?.meta?.changes ?? 0;

    await appendAudit(
      db,
      actor,
      'users.updateStatus',
      'user',
      targetId,
      `Changed ${target.email} status to ${nextStatus}`,
      {
        status: nextStatus,
        before: { status: target.status },
        after: { status: nextStatus },
        sessionsRevoked,
        upcomingBookings,
      },
    );
    return ok(c, { ...toUserDTO(await findUser(db, targetId)), upcomingBookings, sessionsRevoked });
  });

  /**
   * Admin edit of another user's name and/or email. A new email must be unused (any case); it
   * signs the person out everywhere and marks the address unverified until they sign in with it.
   */
  app.patch('/:id/details', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const targetId = c.req.param('id');
    const body = await readJsonObject(c);
    const target = await findUser(db, targetId);
    if (target.role === 'FOUNDER' && actor.role !== 'FOUNDER') {
      throw new AppError('FORBIDDEN', 'Only a Founder can change a Founder account.');
    }
    assertNotMerged(target);

    const patch: Partial<typeof schema.users.$inferInsert> = {};
    const before: Record<string, string> = {};
    const after: Record<string, string> = {};
    if (body.fullName !== undefined) {
      const name = validatePersonName(body.fullName, 'Full name');
      if (!name.ok) throw new AppError('VALIDATION_ERROR', name.message);
      if (name.value !== target.fullName) {
        patch.fullName = name.value;
        before.fullName = target.fullName;
        after.fullName = name.value;
      }
    }
    let emailChanged = false;
    if (body.email !== undefined) {
      const email = validateEmailAddress(body.email);
      if (!email.ok) throw new AppError('VALIDATION_ERROR', email.message);
      if (email.value !== target.email) {
        if (targetId === actor.id) {
          throw new AppError('FORBIDDEN', 'You cannot change your own email here. Ask another administrator.');
        }
        const taken = await findByEmail(db, email.value);
        if (taken && taken.id !== targetId) throw new AppError('CONFLICT', existsMessage(taken));
        const aliasOf = await aliasOwner(db, email.value);
        if (aliasOf && aliasOf.id !== targetId) throw new AppError('CONFLICT', aliasTakenMessage(email.value, aliasOf));
        if (aliasOf) {
          throw new AppError('CONFLICT', `${email.value} is already a sign-in address of this account (from a merge).`);
        }
        patch.email = email.value;
        patch.emailVerified = false;
        before.email = target.email;
        after.email = email.value;
        emailChanged = true;
      }
    }
    if (!Object.keys(patch).length) return ok(c, toUserDTO(target));

    const now = new Date().toISOString();
    const summary = emailChanged
      ? `Changed ${target.email} email to ${after.email}`
      : `Renamed ${target.email} to "${after.fullName}"`;
    try {
      await db.batch([
        db
          .update(schema.users)
          .set({ ...patch, updatedAt: now })
          .where(eq(schema.users.id, targetId)),
        ...(emailChanged
          ? [
              db
                .update(schema.sessions)
                .set({ revokedAt: now })
                .where(and(eq(schema.sessions.userId, targetId), sql`revoked_at IS NULL`)),
              cancelPendingInvites(db, target.email, 'Superseded: email changed'),
            ]
          : []),
        auditStatement(db, actor, 'users.updateDetails', 'user', targetId, summary, { before, after }),
        ...(emailChanged && target.status === 'INVITED'
          ? notificationStatements(db, [inviteNotice({ id: targetId, email: after.email! })])
          : []),
      ]);
    } catch (err) {
      const raced = patch.email ? await findByEmail(db, patch.email) : undefined;
      if (raced && raced.id !== targetId) throw new AppError('CONFLICT', existsMessage(raced));
      throw err;
    }
    return ok(c, toUserDTO(await findUser(db, targetId)));
  });

  /**
   * Founder only: remove a username that should not be shown (docs/USERNAMES.md "Clearing a username").
   * The person picks a new one at their next visit and cannot book until they do. username_changed_at
   * is kept, so clearing never hands out an extra early change. Bookings and swap requests stay as they
   * are; other candidates see "Booked" until a new name is chosen.
   */
  app.post('/:id/clear-username', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.clear_username');
    const db = getDb(c.env.DB);
    const target = await findUser(db, c.req.param('id'));
    assertNotMerged(target);
    const previous = target.username;
    if (!previous) throw new AppError('CONFLICT', 'This account has no username to clear.');

    const now = new Date().toISOString();
    // Guarded on the name the founder saw: if the person renamed themselves meanwhile, nothing changes.
    const cleared = await db
      .update(schema.users)
      .set({ username: null, updatedAt: now })
      .where(and(eq(schema.users.id, target.id), eq(schema.users.username, previous)))
      .returning({ id: schema.users.id });
    if (!cleared.length) throw new AppError('CONFLICT', 'The username just changed. Refresh and try again.');
    await appendAudit(
      db,
      actor,
      'users.clearUsername',
      'user',
      target.id,
      `Cleared the username @${previous} of ${target.email}`,
      { before: { username: previous }, after: { username: null } },
    );
    return ok(c, toUserDTO(await findUser(db, target.id)));
  });

  /**
   * Revoke a pending invite: hard-deletes an INVITED account that never signed in and has no
   * history. Accounts with bookings, evaluations or sessions are never deleted; suspend them.
   */
  app.delete('/:id', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const target = await findUser(db, c.req.param('id'));
    await assertCanChange(db, actor, target, {
      losesFounder: true,
      selfMessage: 'You cannot remove your own account.',
    });
    if (target.status !== 'INVITED' || target.lastLoginAt) {
      throw new AppError(
        'CONFLICT',
        'Only a pending invite can be removed. Suspend this account instead; its history is kept.',
      );
    }
    try {
      await db.batch([
        cancelPendingInvites(db, target.email, 'Invite revoked'),
        db.delete(schema.users).where(and(eq(schema.users.id, target.id), eq(schema.users.status, 'INVITED'))),
        auditStatement(db, actor, 'users.revokeInvite', 'user', target.id, `Revoked the invite for ${target.email}`, {
          before: { email: target.email, fullName: target.fullName, role: target.role, status: target.status },
        }),
      ]);
    } catch {
      // A foreign key (booking, slot assignment, session...) still points at the account.
      throw new AppError('CONFLICT', 'This account already has history (bookings or sessions). Suspend it instead.');
    }
    return ok(c, { id: target.id, removed: true });
  });

  /** Everything the user drawer shows: account, profile, booking counts and the account's audit trail. */
  app.get('/:id/detail', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.manage');
    const db = getDb(c.env.DB);
    const target = await findUser(db, c.req.param('id'));
    const now = new Date().toISOString();
    const [profileRow, upcomingBookings, totals, audit, aliases] = await Promise.all([
      loadProfileRow(db, target.id),
      upcomingBookingCount(db, target.id, now),
      db.get<{ bookings: number; evaluations: number }>(sql`
        SELECT
          (SELECT COUNT(*) FROM bookings WHERE candidate_id = ${target.id} OR interviewer_id = ${target.id}) AS bookings,
          (SELECT COUNT(*) FROM evaluations e WHERE e.interviewer_id = ${target.id}
             OR e.booking_id IN (SELECT id FROM bookings WHERE candidate_id = ${target.id})) AS evaluations`),
      db
        .select()
        .from(schema.auditLogs)
        .where(and(eq(schema.auditLogs.entityType, 'user'), eq(schema.auditLogs.entityId, target.id)))
        .orderBy(desc(schema.auditLogs.timestampUtc))
        .limit(50)
        .all(),
      listAliases(db, target.id),
    ]);
    return ok(c, {
      user: toUserDTO(target),
      aliases,
      profile: toProfileDTO(target, profileRow, true),
      stats: { bookingsTotal: totals?.bookings ?? 0, upcomingBookings, evaluations: totals?.evaluations ?? 0 },
      audit: audit.map((a) => {
        let diff: Record<string, unknown> = {};
        try {
          diff = JSON.parse(a.diffSanitized || '{}') as Record<string, unknown>;
        } catch {
          diff = {};
        }
        return {
          id: a.id,
          timestampUtc: a.timestampUtc,
          actorId: a.actorId,
          actorRole: a.actorRole,
          action: a.action,
          entityType: a.entityType,
          entityId: a.entityId,
          summary: a.summary,
          severity: a.severity,
          diff,
        };
      }),
    });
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
    if (target.id === actor.id) throw new AppError('VALIDATION_ERROR', 'You are already the primary owner.');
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

    const name = validatePersonName(body.fullName, 'Full name');
    if (!name.ok) throw new AppError('VALIDATION_ERROR', name.message);
    let timezone: string;
    if (body.timezone) {
      timezone = sanitize(body.timezone, 64);
      if (!isValidTimeZone(timezone))
        throw new AppError('VALIDATION_ERROR', 'Timezone must be a valid IANA zone, e.g. Asia/Kolkata.');
    } else {
      // Not changing it: keep the stored zone, but repair one that older data left invalid.
      timezone = isValidTimeZone(actor.timezone) ? actor.timezone : DEFAULT_TIMEZONE;
    }

    // A different zone picked by the person is a manual choice: auto-detection never replaces it.
    const manual = Boolean(body.timezone) && !isSameTimeZone(timezone, actor.timezone);
    const now = new Date().toISOString();
    await db
      .update(schema.users)
      .set({ fullName: name.value, timezone, ...(manual ? { timezoneSource: 'manual' as const } : {}), updatedAt: now })
      .where(eq(schema.users.id, actor.id))
      .run();
    await appendAudit(db, actor, 'profile.updateSelf', 'user', actor.id, 'Updated own profile details', {
      before: { fullName: actor.fullName, timezone: actor.timezone },
      after: { fullName: name.value, timezone },
    });

    return ok(c, toUserDTO(await findUser(db, actor.id)));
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
    // Filters (severity, action, actor, entity, dates) and pages: services/audit-query.ts.
    return listAuditPage(c, getDb(c.env.DB));
  });

  return app;
}
