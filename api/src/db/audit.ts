import { sql, type SQL } from 'drizzle-orm';
import { auditSeverityOf } from '../../../shared/audit-severity';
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

/**
 * The audit insert, for callers that put it in the same D1 batch as the change it records.
 * Severity comes from the action (shared/audit-severity.ts); call sites never pass it.
 */
export function auditStatement(
  db: DrizzleDb,
  actor: ActorInfo | null,
  action: string,
  entityType: string,
  entityId: string,
  summary: string,
  diff: Record<string, unknown> = {},
  opts: { guard?: SQL } = {},
) {
  const actorId = actor?.id ?? 'system';
  return db.insert(schema.auditLogs).values({
    id: generateId('aud'),
    timestampUtc: new Date().toISOString(),
    // With a guard the row (and so the whole batch) fails NOT NULL unless the guard holds.
    actorId: opts.guard ? sql`CASE WHEN ${opts.guard} THEN ${actorId} END` : actorId,
    actorRole: actor?.role ?? 'SYSTEM',
    action,
    entityType,
    entityId,
    summary: summary.slice(0, 300),
    diffSanitized: JSON.stringify(redact(diff)),
    severity: auditSeverityOf(action),
  });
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
  await auditStatement(db, actor, action, entityType, entityId, summary, diff).run();
}
