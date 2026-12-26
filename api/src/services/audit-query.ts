/**
 * GET /api/users/audit: newest-first audit entries with optional filters (docs/API_CONTRACT.md).
 *
 *   ?severity=CRITICAL or CRITICAL,HIGH   importance (shared/audit-severity.ts)
 *   ?action=users.updateRole              one action; a trailing dot is a prefix: ?action=users.
 *   ?action=users.,auth.,profile.          a comma list (up to 10) matches any of them (the Users page
 *                                         Identity audit tab, docs/USERS_ADMIN.md)
 *   ?actorId=usr_...                      who did it ('system' for scheduled jobs)
 *   ?entityType=user                      what it was done to
 *   ?from=2026-12-01&to=2026-12-31        UTC calendar days, both inclusive
 *   ?limit=&cursor=                       keyset pages (lib/pagination.ts), default 200 rows
 *
 * `data` stays the array (each item now carries `severity`); the envelope gains `nextCursor`.
 * Each filter has an index whose second column is timestamp_utc (0001, 0007, 0010), so a page is
 * a range scan, not a sort of the whole log.
 */
import type { Context } from 'hono';
import { and, desc, eq, gte, inArray, lt, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { AUDIT_SEVERITIES } from '../../../shared/audit-severity';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';
import { AppError } from '../lib/errors';
import { afterCondition, readPage, toPage, type SortKey } from '../lib/pagination';
import { okPage } from '../lib/response';

export const AUDIT_PAGE_SIZE = 200;

const AUDIT_ORDER: SortKey[] = [
  { column: schema.auditLogs.timestampUtc, dir: 'desc' },
  { column: schema.auditLogs.id, dir: 'desc' },
];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day: 2026-02-30 and 2026-13-01 are refused (Date would roll them over or fail). */
function isRealDay(v: string): boolean {
  if (!DAY.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
}
const day = (label: string) =>
  z
    .string()
    .refine(isRealDay, { error: `${label} must be a date like 2026-12-31.` })
    .optional();

const MAX_ACTIONS = 10;
const ACTION = /^[A-Za-z_]+(\.[A-Za-z_]+)*\.?$/;
/** One action ('users.updateRole') or an area prefix ending in a dot ('users.'). */
const isActionPattern = (v: string) => v.length > 0 && v.length <= 80 && ACTION.test(v);

const severityList = z
  .string()
  .transform((v) => [...new Set(v.split(',').map((s) => s.trim().toUpperCase()))])
  .refine((list) => list.length > 0 && list.every((s) => (AUDIT_SEVERITIES as readonly string[]).includes(s)), {
    error: 'severity must be CRITICAL, HIGH or MEDIUM (or a comma-separated list of them).',
  })
  .transform((list) => list as (typeof AUDIT_SEVERITIES)[number][]);

export const auditFilterSchema = z
  .object({
    severity: severityList.optional(),
    action: z
      .string()
      .max(400)
      .transform((v) => [...new Set(v.split(',').map((s) => s.trim()))])
      .refine((list) => list.length > 0 && list.length <= MAX_ACTIONS && list.every(isActionPattern), {
        error: `action must look like users.updateRole (or users. for all), or a comma list of up to ${MAX_ACTIONS}.`,
      })
      .optional(),
    actorId: z
      .string()
      .regex(/^[\w-]{1,64}$/, { error: 'actorId is not a valid id.' })
      .optional(),
    entityType: z
      .string()
      .regex(/^[a-z_]{1,40}$/, { error: 'entityType must be lowercase letters and underscores.' })
      .optional(),
    from: day('from'),
    to: day('to'),
  })
  .refine((f) => !f.from || !f.to || f.from <= f.to, { error: 'from must be on or before to.' });

export type AuditFilters = z.infer<typeof auditFilterSchema>;

function nextDay(v: string): string {
  const d = new Date(`${v}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}

/** Reads the filter query parameters; 400 on anything malformed. Empty values mean "no filter". */
export function readAuditFilters(c: Context): AuditFilters {
  const raw: Record<string, string> = {};
  for (const key of ['severity', 'action', 'actorId', 'entityType', 'from', 'to'] as const) {
    const v = c.req.query(key)?.trim();
    if (v) raw[key] = v;
  }
  const parsed = auditFilterSchema.safeParse(raw);
  if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid filter.');
  return parsed.data;
}

export function auditFilterConditions(f: AuditFilters): SQL[] {
  const t = schema.auditLogs;
  const where: SQL[] = [];
  if (f.severity)
    where.push(f.severity.length === 1 ? eq(t.severity, f.severity[0]!) : inArray(t.severity, f.severity));
  if (f.action) {
    // Prefix as a range ('users.' <= action < 'users/'), so idx_audit_action still applies.
    const one = (a: string): SQL =>
      a.endsWith('.') ? and(gte(t.action, a), lt(t.action, `${a.slice(0, -1)}/`))! : eq(t.action, a);
    where.push(f.action.length === 1 ? one(f.action[0]!) : or(...f.action.map(one))!);
  }
  if (f.actorId) where.push(eq(t.actorId, f.actorId));
  if (f.entityType) where.push(eq(t.entityType, f.entityType));
  if (f.from) where.push(gte(t.timestampUtc, `${f.from}T00:00:00.000Z`));
  if (f.to) where.push(lt(t.timestampUtc, nextDay(f.to)));
  return where;
}

export async function listAuditPage(c: Context, db: DrizzleDb) {
  const filters = readAuditFilters(c);
  const page = readPage(c, AUDIT_ORDER, AUDIT_PAGE_SIZE);
  const t = schema.auditLogs;
  const rows = await db
    .select({
      id: t.id,
      timestampUtc: t.timestampUtc,
      actorId: t.actorId,
      actorRole: t.actorRole,
      action: t.action,
      entityType: t.entityType,
      entityId: t.entityId,
      summary: t.summary,
      severity: t.severity,
    })
    .from(t)
    .where(and(...auditFilterConditions(filters), afterCondition(AUDIT_ORDER, page.after)))
    .orderBy(desc(t.timestampUtc), desc(t.id))
    .limit(page.limit + 1)
    .all();
  return okPage(
    c,
    toPage(rows, page, (r) => [r.timestampUtc, r.id]),
  );
}
