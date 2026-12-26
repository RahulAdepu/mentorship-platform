import { Hono } from 'hono';
import { and, eq, ne } from 'drizzle-orm';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { getDb } from '../db/drizzle';
import * as schema from '../db/schema';
import { loadProfileRow, toProfileDTO } from '../services/profiles';
import { validateMyProfile } from '../../../shared/profile';
import { isSameTimeZone, isValidTimeZone, shouldAutoUpdateTimezone } from '../../../shared/datetime';
import { toUserDTO } from '../lib/user-dto';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

/**
 * The signed-in user's own resources. Every handler acts on the session's user id only, so
 * nothing here can read or write another person's data.
 */
export function meRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/profile', async (c) => {
    const actor = c.get('actor');
    const db = getDb(c.env.DB);
    const user = await db.select().from(schema.users).where(eq(schema.users.id, actor.id)).get();
    if (!user) throw new AppError('NOT_FOUND', 'User not found.');
    return ok(c, toProfileDTO(user, await loadProfileRow(db, actor.id), true));
  });

  app.put('/profile', async (c) => {
    const actor = c.get('actor');
    const db = getDb(c.env.DB);
    const body = await readJsonObject(c);

    const result = validateMyProfile(body);
    if (!result.ok) throw new AppError('VALIDATION_ERROR', result.message);
    const p = result.data;

    const now = new Date().toISOString();
    const values = {
      headline: p.headline,
      bio: p.bio,
      location: p.location,
      phone: p.phone,
      linkedinUrl: p.linkedinUrl,
      githubUrl: p.githubUrl,
      portfolioUrl: p.portfolioUrl,
      yearsExperience: p.yearsExperience,
      skills: JSON.stringify(p.skills),
      experience: JSON.stringify(p.experience),
      education: JSON.stringify(p.education),
      updatedAt: now,
    };
    const userPatch: Partial<typeof schema.users.$inferInsert> = {};
    if (p.fullName !== undefined) userPatch.fullName = p.fullName;
    if (p.timezone !== undefined) {
      userPatch.timezone = p.timezone;
      // A different zone picked here is the person's own choice: auto-detection never replaces it.
      if (!isSameTimeZone(p.timezone, actor.timezone)) userPatch.timezoneSource = 'manual';
    }

    // Profile upsert and name/zone change commit together or not at all.
    const upsert = db
      .insert(schema.userProfiles)
      .values({ userId: actor.id, ...values, createdAt: now })
      .onConflictDoUpdate({ target: schema.userProfiles.userId, set: values });
    if (Object.keys(userPatch).length) {
      await db.batch([
        upsert,
        db
          .update(schema.users)
          .set({ ...userPatch, updatedAt: now })
          .where(eq(schema.users.id, actor.id)),
      ]);
    } else {
      await upsert.run();
    }

    await appendAudit(db, actor, 'profile.updateSelf', 'user_profile', actor.id, 'Updated own profile', {
      fields: Object.keys(body).filter((k) => k in p),
      skills: p.skills.length,
      experience: p.experience.length,
      education: p.education.length,
    });

    const user = await db.select().from(schema.users).where(eq(schema.users.id, actor.id)).get();
    return ok(c, toProfileDTO(user!, await loadProfileRow(db, actor.id), true));
  });

  /**
   * PATCH /api/me/timezone { timezone }: the app sends the browser's zone after sign-in. It replaces the
   * stored zone only while that is the untouched default or was itself detected ('default' / 'auto');
   * a zone chosen in My Profile ('manual') is kept. The guard is in the UPDATE, so a manual change made
   * at the same moment cannot be overwritten. Responds { user, applied }.
   */
  app.patch('/timezone', async (c) => {
    const actor = c.get('actor');
    const db = getDb(c.env.DB);
    const body = await readJsonObject(c);
    const timezone = typeof body.timezone === 'string' ? body.timezone.trim() : '';
    if (!isValidTimeZone(timezone)) {
      throw new AppError('VALIDATION_ERROR', 'Timezone must be a valid IANA zone, e.g. Asia/Kolkata.');
    }

    const current = await db.select().from(schema.users).where(eq(schema.users.id, actor.id)).get();
    if (!current) throw new AppError('NOT_FOUND', 'User not found.');
    if (!shouldAutoUpdateTimezone(current.timezoneSource, current.timezone, timezone)) {
      return ok(c, { user: toUserDTO(current), applied: false });
    }

    const now = new Date().toISOString();
    const result = await db
      .update(schema.users)
      .set({ timezone, timezoneSource: 'auto', updatedAt: now })
      .where(and(eq(schema.users.id, actor.id), ne(schema.users.timezoneSource, 'manual')))
      .run();
    const applied = Boolean((result as { meta?: { changes?: number } }).meta?.changes);
    if (applied) {
      await appendAudit(db, actor, 'profile.timezoneAuto', 'user', actor.id, 'Time zone set from the browser', {
        before: { timezone: current.timezone, source: current.timezoneSource },
        after: { timezone, source: 'auto' },
      });
    }
    const user = await db.select().from(schema.users).where(eq(schema.users.id, actor.id)).get();
    return ok(c, { user: toUserDTO(user!), applied });
  });

  return app;
}
