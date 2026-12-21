import type { ActorInfo } from '../env';
import { generateId } from '../lib/crypto';
import type { DrizzleDb } from './drizzle';
import * as schema from './schema';

const REDACTED_KEYS = new Set(['token', 'tokenHash', 'code', 'codeHash', 'otp', 'pepper', 'secret', 'password']);

function redact(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = REDACTED_KEYS.has(k) ? '[REDACTED]' : v;
  }
  return out;
}

export async function appendAudit(
  db: DrizzleDb,
  actor: ActorInfo | null,
  action: string,
  entityType: string,
  entityId: string,
  summary: string,
  diff: Record<string, unknown> = {},
): Promise<void> {
  await db
    .insert(schema.auditLogs)
    .values({
      id: generateId('aud'),
      timestampUtc: new Date().toISOString(),
      actorId: actor?.id ?? 'system',
      actorRole: actor?.role ?? 'SYSTEM',
      action,
      entityType,
      entityId,
      summary: summary.slice(0, 300),
      diffSanitized: JSON.stringify(redact(diff)),
    })
    .run();
}
