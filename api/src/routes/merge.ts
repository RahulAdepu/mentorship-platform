import { Hono, type Context } from 'hono';
import { eq } from 'drizzle-orm';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { normalizeEmail } from '../lib/validate';
import { ok } from '../lib/response';
import { authorize } from '../middleware/rbac';
import { getDb, type DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';
import { executeMerge, MergeNotFound, MergeStale, planMerge, toMergeUserDTO } from '../services/merge';
import { listAliases } from '../services/email-aliases';
import { parseProfileChoices, type MergeResultDTO } from '../../../shared/merge';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function readId(raw: unknown, label: string): string {
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (!v) throw new AppError('VALIDATION_ERROR', `Choose the account to ${label}.`);
  if (!ID.test(v)) throw new AppError('VALIDATION_ERROR', 'Unknown account id.');
  return v;
}

async function preview(c: Context<HonoEnv>, db: DrizzleDb, keepId: string, removeId: string) {
  try {
    return await planMerge(db, c.get('actor'), keepId, removeId);
  } catch (err) {
    if (err instanceof MergeNotFound) throw new AppError('NOT_FOUND', 'One of the accounts was not found.');
    throw err;
  }
}

/**
 * Account merge (docs/ACCOUNT_MERGE.md), mounted at /api/users/merge. Founder only.
 *   GET  /preview?keep=&remove=   (or POST /preview {keepId, removeId}) what would happen
 *   POST /                        run it: {keepId, removeId, confirmEmail, keepVersion, removeVersion, profileChoices}
 */
export function mergeRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/preview', async (c) => {
    authorize(c.get('actor').role, 'users.merge');
    const db = getDb(c.env.DB);
    const plan = await preview(c, db, readId(c.req.query('keep'), 'keep'), readId(c.req.query('remove'), 'remove'));
    return ok(c, plan.preview);
  });

  app.post('/preview', async (c) => {
    authorize(c.get('actor').role, 'users.merge');
    const db = getDb(c.env.DB);
    const body = await readJsonObject(c);
    const plan = await preview(c, db, readId(body.keepId, 'keep'), readId(body.removeId, 'remove'));
    return ok(c, plan.preview);
  });

  app.post('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'users.merge');
    const db = getDb(c.env.DB);
    const body = await readJsonObject(c);
    const keepId = readId(body.keepId, 'keep');
    const removeId = readId(body.removeId, 'remove');
    const keepVersion = typeof body.keepVersion === 'string' ? body.keepVersion : '';
    const removeVersion = typeof body.removeVersion === 'string' ? body.removeVersion : '';
    if (!keepVersion || !removeVersion) {
      throw new AppError('VALIDATION_ERROR', 'Preview the merge first (the account versions are missing).');
    }
    const choices = parseProfileChoices(body.profileChoices);
    if (!choices.ok) throw new AppError('VALIDATION_ERROR', choices.message);

    const plan = await preview(c, db, keepId, removeId);
    if (!plan.preview.canMerge) throw new AppError('CONFLICT', plan.preview.blockers[0]!.message);
    // Typed confirmation: the duplicate's email, exactly (case and surrounding spaces ignored).
    if (normalizeEmail(body.confirmEmail ?? '') !== normalizeEmail(plan.remove.email)) {
      throw new AppError('VALIDATION_ERROR', `Type ${plan.remove.email} exactly to confirm.`);
    }
    const stale = () =>
      c.json(
        {
          ok: false,
          requestId: c.get('requestId'),
          error: {
            code: 'CONFLICT' as const,
            message:
              'One of the accounts changed since you previewed the merge. Review the updated preview and try again.',
            details: { preview: plan.preview },
          },
        },
        409,
      );
    if (plan.keep.updatedAt !== keepVersion || plan.remove.updatedAt !== removeVersion) return stale();

    let outcome: Awaited<ReturnType<typeof executeMerge>>;
    try {
      outcome = await executeMerge(db, c.env.DB, actor, plan, {
        keepVersion,
        removeVersion,
        profileChoices: choices.value,
      });
    } catch (err) {
      if (!(err instanceof MergeStale)) throw err;
      const fresh = await preview(c, db, keepId, removeId);
      if (!fresh.preview.canMerge) throw new AppError('CONFLICT', fresh.preview.blockers[0]!.message);
      plan.preview = fresh.preview;
      return stale();
    }

    const kept = await db.select().from(schema.users).where(eq(schema.users.id, keepId)).get();
    const result: MergeResultDTO = {
      mergeId: outcome.mergeId,
      keep: toMergeUserDTO(kept!),
      removedId: removeId,
      removedEmail: plan.remove.email,
      moved: plan.preview.moves,
      conflictsResolved: plan.preview.conflicts.filter((x) => x.kind !== 'SELF_INTERVIEW').length,
      sessionsRevoked: outcome.sessionsRevoked,
      signInEmails: [kept!.email, ...(await listAliases(db, keepId))],
    };
    return ok(c, result);
  });

  return app;
}
