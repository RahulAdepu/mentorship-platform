import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { getDb } from '../db/drizzle';
import * as schema from '../db/schema';
import { loadProfileRow, toProfileDTO } from '../services/profiles';
import { validateMyProfile } from '../../../shared/profile';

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
      resumeUrl: p.resumeUrl,
      yearsExperience: p.yearsExperience,
      skills: JSON.stringify(p.skills),
      experience: JSON.stringify(p.experience),
      education: JSON.stringify(p.education),
      updatedAt: now,
    };
    const userPatch: Partial<typeof schema.users.$inferInsert> = {};
    if (p.fullName !== undefined) userPatch.fullName = p.fullName;
    if (p.timezone !== undefined) userPatch.timezone = p.timezone;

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

  return app;
}
