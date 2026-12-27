import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { getDb } from '../db/drizzle';
import { authorize } from '../middleware/rbac';
import { BackupConfigError, listBackups, startBackup, stepBackup } from '../services/backup';
import { BACKUP_MANUAL_COOLDOWN_MINUTES, type BackupStartDTO } from '../../../shared/backups';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

/**
 * Database backups (docs/BACKUPS.md), mounted at /api/ops/backups.
 *   GET  /   recent backups and the current run (admins; no data, only names, sizes and row counts)
 *   POST /   start a backup now (Founder only). One per BACKUP_MANUAL_COOLDOWN_MINUTES, never two at
 *            once (enforced in D1, so it holds across Worker isolates). Runs the first step in this
 *            request; a small database finishes here, a larger one is finished by the 5-minute cron.
 */
export function backupRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/', async (c) => {
    authorize(c.get('actor').role, 'ops.backups_view');
    return ok(c, await listBackups(c.env, c.env.DB));
  });

  app.post('/', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'ops.backups_run');
    if (!c.env.BACKUPS) {
      throw new AppError('CONFLICT', 'Backups are not configured: no R2 bucket is bound as BACKUPS.');
    }
    let res: Awaited<ReturnType<typeof startBackup>>;
    try {
      res = await startBackup(c.env, c.env.DB, { trigger: 'manual', actor });
    } catch (err) {
      if (err instanceof BackupConfigError) throw new AppError('INTEGRATION_FAILED', err.message);
      throw err;
    }
    if (!res.started) {
      if (res.reason === 'COOLDOWN') {
        throw new AppError(
          'RATE_LIMITED',
          `A backup started less than ${BACKUP_MANUAL_COOLDOWN_MINUTES} minutes ago. Try again later.`,
        );
      }
      throw new AppError('CONFLICT', 'A backup is already running. It finishes on its own within a few minutes.');
    }
    await appendAudit(
      getDb(c.env.DB),
      actor,
      'ops.backupManual',
      'backups',
      res.state.id,
      `Started a manual database backup (${res.state.id})`,
      { environment: res.state.environment, encrypted: !!res.state.keyFingerprint },
    );
    const step = await stepBackup(c.env, c.env.DB);
    const body: BackupStartDTO = {
      id: res.state.id,
      status: step?.status ?? 'RUNNING',
      finished: step?.finished ?? false,
    };
    return ok(c, body, 201);
  });

  return app;
}
