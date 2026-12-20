import type { ActorInfo } from '../env';
import { generateId } from '../lib/crypto';

const REDACTED_KEYS = new Set(['token', 'tokenHash', 'code', 'codeHash', 'otp', 'pepper', 'secret', 'password']);

function redact(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = REDACTED_KEYS.has(k) ? '[REDACTED]' : v;
  }
  return out;
}

export async function appendAudit(
  db: D1Database,
  actor: ActorInfo | null,
  action: string,
  entityType: string,
  entityId: string,
  summary: string,
  diff: Record<string, unknown> = {},
): Promise<void> {
  await db.prepare(
    `INSERT INTO audit_logs (id, timestamp_utc, actor_id, actor_role, action, entity_type, entity_id, summary, diff_sanitized)
     VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    generateId('aud'),
    actor?.id ?? 'system',
    actor?.role ?? 'SYSTEM',
    action,
    entityType,
    entityId,
    summary.slice(0, 300),
    JSON.stringify(redact(diff)),
  ).run();
}
