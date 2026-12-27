/**
 * Weekly database backup to R2 (docs/BACKUPS.md).
 *
 * What it writes, per run, under backups/<env>/<YYYY-MM-DD>T<HHmm>Z/:
 *   <table>.<NNNN>.ndjson.gz[.enc]   up to BACKUP_ROWS_PER_FILE rows each, one JSON array per line
 *                                    (values in manifest column order), gzip, then AES-256-GCM when
 *                                    BACKUP_ENCRYPTION_KEY is set
 *   manifest.json                    written last: tables, columns, foreign keys, row counts, sha256
 *                                    of every file, schema version, migrations, triggers. A folder
 *                                    without a manifest is incomplete and is never restored.
 *
 * Why chunked and resumable: the Workers Free plan allows 10 ms of CPU per invocation (cron or HTTP),
 * so one invocation does a bounded step (at most BACKUP_MAX_ROWS_PER_STEP rows in BACKUP_MAX_FILES_PER_STEP
 * files) and saves its
 * progress in system_settings ('backupState'); the 5-minute cron continues it. A small database
 * (today's: a few MB) finishes in one or two steps. Every step is idempotent: a file is named by its
 * table and index, so a step that dies is simply redone (same names, overwritten).
 *
 * Consistency: tables are read children-first (reverse foreign-key order). Parents are never deleted
 * while referenced, so every child row in a backup finds its parent, even if the app keeps writing
 * between steps. Slot counters are not trusted from the backup: restore lets the triggers recount
 * them (scripts/restore-backup.mjs).
 *
 * Concurrency: starting a run and every step are compare-and-swap updates of the 'backupState' row,
 * and a step holds a lease while it works, so overlapping cron runs or a manual "Run now" can never
 * run the same backup twice or two backups at once. The weekly slot is claimed like retention.ts does.
 */
import type { ActorInfo, Env } from '../env';
import { getDb } from '../db/drizzle';
import { appendAudit } from '../db/audit';
import { enqueueNotifications } from './notifications';
import packageJson from '../../../package.json';
import {
  BACKUP_MANUAL_COOLDOWN_MINUTES,
  BACKUP_RETENTION_COUNT,
  BACKUP_SCHEDULE_TEXT,
  type BackupListDTO,
  type BackupRunDTO,
  type BackupSummaryDTO,
  type BackupTrigger,
} from '../../../shared/backups';

/** Rows per file (keyset pages by rowid). */
export const BACKUP_ROWS_PER_FILE = 500;
/** Files written per step; keeps a step far inside 10 ms CPU and the subrequest limits. */
export const BACKUP_MAX_FILES_PER_STEP = 24;
/** Rows read per step: CPU scales with rows, so many small tables still finish in one step. */
export const BACKUP_MAX_ROWS_PER_STEP = 3000;
/** Empty or finished tables still cost a query; cap queries per step too. */
const BACKUP_MAX_QUERIES_PER_STEP = 60;
/** A step holds the run this long; a step that died is retried after it. */
export const BACKUP_LEASE_MS = 5 * 60 * 1000;
/** Steps that start but never save (e.g. killed for CPU) before the run is marked FAILED. */
const BACKUP_MAX_STEP_ATTEMPTS = 6;
/** Steps that throw before the run is marked FAILED. */
const BACKUP_MAX_FAILURES = 3;
/** Weekly run: Sunday (UTC day 0), first cron tick at or after this hour. */
export const BACKUP_WEEKDAY_UTC = 0;
export const BACKUP_HOUR_UTC = 4;

export const BACKUP_STATE_KEY = 'backupState';
export const BACKUP_WEEKLY_KEY = 'backupWeeklyLastRunAt';
export const BACKUP_FORMAT = 'mentorship-backup';
export const BACKUP_FORMAT_VERSION = 1;

const APP_VERSION: string = (packageJson as { version?: string }).version ?? '0.0.0';

// ── Types ────────────────────────────────────────────────────────────────────

export interface ForeignKeySpec {
  from: string;
  table: string;
  to: string | null;
}

export interface TableSpec {
  name: string;
  columns: string[];
  foreignKeys: ForeignKeySpec[];
}

export interface BackupFileEntry {
  /** Object name relative to the backup folder. */
  name: string;
  rows: number;
  bytes: number;
  sha256: string;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  id: string;
  environment: string;
  trigger: BackupTrigger;
  startedAt: string;
  finishedAt: string;
  startedBy: string | null;
  appVersion: string;
  schemaVersion: string | null;
  migrations: Array<{ id: number; name: string; appliedAt: string | null }>;
  compression: 'gzip';
  encryption: null | { algorithm: 'AES-256-GCM'; keyFingerprint: string; ivBytes: 12; aad: 'file-name' };
  /** Restore (parents-first) order. */
  tables: Array<TableSpec & { rows: number; files: BackupFileEntry[] }>;
  triggers: Array<{ name: string; table: string; sql: string }>;
  totals: { rows: number; files: number; bytes: number };
}

interface BackupState {
  v: 1;
  id: string;
  prefix: string;
  environment: string;
  trigger: BackupTrigger;
  status: 'RUNNING' | 'DONE' | 'FAILED';
  startedAt: string;
  finishedAt: string | null;
  startedById: string | null;
  startedByName: string | null;
  keyFingerprint: string | null;
  schemaVersion: string | null;
  migrations: BackupManifest['migrations'];
  /** Read order (children first). */
  tables: TableSpec[];
  triggers: BackupManifest['triggers'];
  tableIndex: number;
  lastRowid: number;
  rowCounts: Record<string, number>;
  files: Record<string, BackupFileEntry[]>;
  leaseUntil: string | null;
  stepAttempts: number;
  failures: number;
  error: string | null;
  totals?: BackupManifest['totals'];
}

export class BackupConfigError extends Error {}

// ── Small helpers ────────────────────────────────────────────────────────────

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Tables that are application data (not SQLite, Cloudflare or wrangler internals). */
export function isDataTable(name: string): boolean {
  return !name.startsWith('sqlite_') && !name.startsWith('_') && name !== 'd1_migrations';
}

/** `2026-12-27T0400Z` (or with seconds when that minute is taken). */
export function backupStamp(now: Date, withSeconds = false): string {
  const iso = now.toISOString();
  return `${iso.slice(0, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${withSeconds ? iso.slice(17, 19) : ''}Z`;
}

/** Start time of a backup id, or null. */
export function stampToIso(id: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})?Z$/.exec(id);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4] ?? '00'}.000Z` : null;
}

export function backupRoot(environment: string): string {
  return `backups/${environment.replace(/[^a-z0-9_-]/gi, '_')}/`;
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', bytes));
}

async function pipeBytes(bytes: Uint8Array, stream: TransformStream<Uint8Array, Uint8Array>): Promise<Uint8Array> {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

export const gzip = (bytes: Uint8Array) => pipeBytes(bytes, new CompressionStream('gzip'));
export const gunzip = (bytes: Uint8Array) => pipeBytes(bytes, new DecompressionStream('gzip'));

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export interface BackupKey {
  key: CryptoKey;
  fingerprint: string;
}

/**
 * The optional AES-256 key from BACKUP_ENCRYPTION_KEY (base64 of exactly 32 bytes). A malformed key
 * is an error, never a silent fallback to plaintext. The fingerprint (first 16 hex of its SHA-256)
 * goes in the manifest so a restore can tell the wrong key from damaged data; the key is never logged.
 */
export async function loadBackupKey(raw: string | undefined): Promise<BackupKey | null> {
  const value = raw?.trim();
  if (!value) return null;
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(value);
  } catch {
    throw new BackupConfigError('BACKUP_ENCRYPTION_KEY is not valid base64.');
  }
  if (bytes.length !== 32) throw new BackupConfigError('BACKUP_ENCRYPTION_KEY must be base64 of exactly 32 bytes.');
  const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { key, fingerprint: (await sha256Hex(bytes)).slice(0, 16) };
}

/** AES-256-GCM: 12-byte random IV, then ciphertext and tag. The file name is the AAD (no swapping files). */
export async function encryptBytes(key: CryptoKey, plain: Uint8Array, name: string): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(name);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, plain));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

export async function decryptBytes(key: CryptoKey, data: Uint8Array, name: string): Promise<Uint8Array> {
  const additionalData = new TextEncoder().encode(name);
  const iv = data.subarray(0, 12);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, data.subarray(12)));
}

/** A D1 value as JSON. BLOBs (none today) become {"$b64": "..."}. */
function encodeValue(v: unknown): unknown {
  if (v instanceof ArrayBuffer) return { $b64: bytesToBase64(new Uint8Array(v)) };
  if (ArrayBuffer.isView(v)) return { $b64: bytesToBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
  if (Array.isArray(v)) return { $b64: bytesToBase64(Uint8Array.from(v as number[])) };
  return v;
}

/** Parents before children (foreign keys), ties and cycles broken by name. Self references ignored. */
export function restoreOrder(tables: TableSpec[]): TableSpec[] {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const done = new Set<string>();
  const visiting = new Set<string>();
  const out: TableSpec[] = [];
  const visit = (t: TableSpec) => {
    if (done.has(t.name) || visiting.has(t.name)) return;
    visiting.add(t.name);
    for (const fk of [...t.foreignKeys].sort((a, b) => a.table.localeCompare(b.table))) {
      const parent = byName.get(fk.table);
      if (parent && parent.name !== t.name) visit(parent);
    }
    visiting.delete(t.name);
    done.add(t.name);
    out.push(t);
  };
  for (const t of [...tables].sort((a, b) => a.name.localeCompare(b.name))) visit(t);
  return out;
}

// ── Reading the schema ───────────────────────────────────────────────────────

async function readSchema(d1: D1Database): Promise<Pick<BackupState, 'tables' | 'triggers' | 'migrations'>> {
  const master = await d1
    .prepare(
      `SELECT type, name, tbl_name AS tbl, sql FROM sqlite_master WHERE type IN ('table', 'trigger') ORDER BY name`,
    )
    .all<{ type: string; name: string; tbl: string; sql: string | null }>();
  const tables: TableSpec[] = [];
  const triggers: BackupState['triggers'] = [];
  for (const row of master.results) {
    if (row.type === 'trigger') {
      if (row.sql && isDataTable(row.tbl)) triggers.push({ name: row.name, table: row.tbl, sql: row.sql });
      continue;
    }
    if (!isDataTable(row.name)) continue;
    const cols = await d1.prepare(`PRAGMA table_info(${quoteIdent(row.name)})`).all<{ cid: number; name: string }>();
    const fks = await d1
      .prepare(`PRAGMA foreign_key_list(${quoteIdent(row.name)})`)
      .all<{ table: string; from: string; to: string | null }>();
    tables.push({
      name: row.name,
      columns: [...cols.results].sort((a, b) => a.cid - b.cid).map((c) => c.name),
      foreignKeys: fks.results.map((f) => ({ from: f.from, table: f.table, to: f.to ?? null })),
    });
  }
  let migrations: BackupState['migrations'] = [];
  try {
    const m = await d1
      .prepare('SELECT id, name, applied_at FROM d1_migrations ORDER BY id')
      .all<{ id: number; name: string; applied_at: string | null }>();
    migrations = m.results.map((r) => ({ id: r.id, name: r.name, appliedAt: r.applied_at ?? null }));
  } catch {
    // No d1_migrations table (unit tests build the schema directly): schema version unknown.
  }
  // Read children first; restore order is the reverse.
  return { tables: restoreOrder(tables).reverse(), triggers, migrations };
}

// ── State (system_settings 'backupState', compare-and-swap) ──────────────────

async function readState(d1: D1Database): Promise<{ raw: string | null; state: BackupState | null }> {
  const row = await d1
    .prepare('SELECT value FROM system_settings WHERE key = ?')
    .bind(BACKUP_STATE_KEY)
    .first<{ value: string }>();
  if (!row) return { raw: null, state: null };
  try {
    const parsed = JSON.parse(row.value) as BackupState;
    return { raw: row.value, state: parsed?.v === 1 ? parsed : null };
  } catch {
    return { raw: row.value, state: null };
  }
}

/** Writes `next` only if the row still holds `oldRaw` (null: only if there is no row). */
async function casState(
  d1: D1Database,
  oldRaw: string | null,
  next: BackupState,
  by = 'system',
): Promise<string | null> {
  const raw = JSON.stringify(next);
  const now = new Date().toISOString();
  const res =
    oldRaw === null
      ? await d1
          .prepare(
            'INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO NOTHING',
          )
          .bind(BACKUP_STATE_KEY, raw, by, now)
          .run()
      : await d1
          .prepare('UPDATE system_settings SET value = ?, updated_by = ?, updated_at = ? WHERE key = ? AND value = ?')
          .bind(raw, by, now, BACKUP_STATE_KEY, oldRaw)
          .run();
  return (res.meta?.changes ?? 0) > 0 ? raw : null;
}

/**
 * Claims this week's scheduled backup: true for exactly one caller per Sunday, from BACKUP_HOUR_UTC.
 * One conditional upsert (like retention.ts), so overlapping cron runs cannot both win.
 */
export async function claimWeeklyBackup(d1: D1Database, now: Date): Promise<boolean> {
  if (now.getUTCDay() !== BACKUP_WEEKDAY_UTC || now.getUTCHours() < BACKUP_HOUR_UTC) return false;
  const iso = now.toISOString();
  const res = await d1
    .prepare(
      `INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES (?1, ?2, 'system', ?2)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
       WHERE substr(system_settings.value, 1, 10) < substr(excluded.value, 1, 10)`,
    )
    .bind(BACKUP_WEEKLY_KEY, iso)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

// ── Starting a run ───────────────────────────────────────────────────────────

export type StartResult =
  | { started: true; state: BackupState }
  | { started: false; reason: 'NOT_CONFIGURED' | 'RUNNING' | 'COOLDOWN' | 'RACE'; state: BackupState | null };

async function freeStamp(bucket: R2Bucket, root: string, now: Date): Promise<string> {
  for (const withSeconds of [false, true]) {
    const id = backupStamp(now, withSeconds);
    const existing = await bucket.list({ prefix: `${root}${id}/`, limit: 1 });
    if (existing.objects.length === 0) return id;
  }
  return `${backupStamp(now, true).slice(0, -1)}${String(now.getUTCMilliseconds()).padStart(3, '0')}Z`;
}

export async function startBackup(
  env: Env,
  d1: D1Database,
  opts: { trigger: BackupTrigger; actor?: ActorInfo | null; now?: Date },
): Promise<StartResult> {
  const now = opts.now ?? new Date();
  const bucket = env.BACKUPS;
  if (!bucket) return { started: false, reason: 'NOT_CONFIGURED', state: null };
  const key = await loadBackupKey(env.BACKUP_ENCRYPTION_KEY); // throws BackupConfigError on a bad key

  const { raw, state: current } = await readState(d1);
  if (current?.status === 'RUNNING') return { started: false, reason: 'RUNNING', state: current };
  if (
    opts.trigger === 'manual' &&
    current &&
    now.getTime() - Date.parse(current.startedAt) < BACKUP_MANUAL_COOLDOWN_MINUTES * 60_000
  ) {
    return { started: false, reason: 'COOLDOWN', state: current };
  }

  const environment = env.APP_ENV || 'production';
  const root = backupRoot(environment);
  const id = await freeStamp(bucket, root, now);
  const schema = await readSchema(d1);
  const next: BackupState = {
    v: 1,
    id,
    prefix: `${root}${id}/`,
    environment,
    trigger: opts.trigger,
    status: 'RUNNING',
    startedAt: now.toISOString(),
    finishedAt: null,
    startedById: opts.actor?.id ?? null,
    startedByName: opts.actor?.fullName ?? null,
    keyFingerprint: key?.fingerprint ?? null,
    schemaVersion: schema.migrations.at(-1)?.name ?? null,
    ...schema,
    tableIndex: 0,
    lastRowid: 0,
    rowCounts: Object.fromEntries(schema.tables.map((t) => [t.name, 0])),
    files: Object.fromEntries(schema.tables.map((t) => [t.name, []])),
    leaseUntil: null,
    stepAttempts: 0,
    failures: 0,
    error: null,
  };
  const written = await casState(d1, raw, next, opts.actor?.id ?? 'system');
  if (!written) return { started: false, reason: 'RACE', state: current };
  console.log(JSON.stringify({ event: 'backup_started', id, trigger: opts.trigger, tables: next.tables.length }));
  return { started: true, state: next };
}

// ── One step ─────────────────────────────────────────────────────────────────

export interface StepResult {
  id: string;
  status: BackupState['status'];
  filesWritten: number;
  finished: boolean;
}

async function writeChunk(
  bucket: R2Bucket,
  state: BackupState,
  table: TableSpec,
  rows: unknown[][],
  key: BackupKey | null,
): Promise<BackupFileEntry> {
  const index = state.files[table.name]!.length;
  const name = `${table.name}.${String(index).padStart(4, '0')}.ndjson.gz${key ? '.enc' : ''}`;
  const text = rows.map((r) => JSON.stringify(r.map(encodeValue))).join('\n') + '\n';
  let body = await gzip(new TextEncoder().encode(text));
  if (key) body = await encryptBytes(key.key, body, name);
  const sha256 = await sha256Hex(body);
  await bucket.put(`${state.prefix}${name}`, body, {
    httpMetadata: { contentType: key ? 'application/octet-stream' : 'application/gzip' },
    customMetadata: { sha256, rows: String(rows.length) },
  });
  return { name, rows: rows.length, bytes: body.byteLength, sha256 };
}

function buildManifest(state: BackupState, finishedAt: string): BackupManifest {
  const tables = restoreOrder(state.tables).map((t) => ({
    ...t,
    rows: state.rowCounts[t.name] ?? 0,
    files: state.files[t.name] ?? [],
  }));
  const allFiles = tables.flatMap((t) => t.files);
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    id: state.id,
    environment: state.environment,
    trigger: state.trigger,
    startedAt: state.startedAt,
    finishedAt,
    startedBy: state.startedByName,
    appVersion: APP_VERSION,
    schemaVersion: state.schemaVersion,
    migrations: state.migrations,
    compression: 'gzip',
    encryption: state.keyFingerprint
      ? { algorithm: 'AES-256-GCM', keyFingerprint: state.keyFingerprint, ivBytes: 12, aad: 'file-name' }
      : null,
    tables,
    triggers: state.triggers,
    totals: {
      rows: tables.reduce((n, t) => n + t.rows, 0),
      files: allFiles.length,
      bytes: allFiles.reduce((n, f) => n + f.bytes, 0),
    },
  };
}

async function listFolders(bucket: R2Bucket, root: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: root, delimiter: '/', cursor });
    out.push(...page.delimitedPrefixes);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out.sort();
}

async function deleteFolder(bucket: R2Bucket, prefix: string): Promise<number> {
  let deleted = 0;
  for (;;) {
    const page = await bucket.list({ prefix, limit: 1000 });
    if (!page.objects.length) return deleted;
    await bucket.delete(page.objects.map((o) => o.key));
    deleted += page.objects.length;
    if (!page.truncated) return deleted;
  }
}

/**
 * Keeps the newest `keep` complete backups (those with a manifest) and deletes older ones, plus
 * incomplete folders older than the backup that just finished (failed or abandoned runs). Only
 * called after a new manifest was written, so a failed run never deletes anything.
 */
export async function pruneBackups(
  bucket: R2Bucket,
  root: string,
  currentId: string,
  keep = BACKUP_RETENTION_COUNT,
): Promise<string[]> {
  const folders = await listFolders(bucket, root);
  const complete: string[] = [];
  const doomed: string[] = [];
  for (const folder of folders) {
    const id = folder.slice(root.length, -1);
    if (await bucket.head(`${folder}manifest.json`)) complete.push(folder);
    else if (id < currentId) doomed.push(folder);
  }
  doomed.push(...complete.slice(0, Math.max(0, complete.length - keep)));
  for (const folder of doomed) await deleteFolder(bucket, folder);
  return doomed.map((f) => f.slice(root.length, -1));
}

async function founderEmails(d1: D1Database, env: Env): Promise<string[]> {
  const rows = await d1
    .prepare(
      `SELECT email FROM users WHERE role = 'FOUNDER' AND status = 'ACTIVE' AND merged_into_id IS NULL ORDER BY email`,
    )
    .all<{ email: string }>();
  const emails = rows.results.map((r) => r.email);
  if (!emails.length && env.FOUNDER_EMAIL) emails.push(env.FOUNDER_EMAIL.trim().toLowerCase());
  return emails;
}

async function finishFailed(env: Env, d1: D1Database, state: BackupState, message: string, now: Date) {
  state.status = 'FAILED';
  state.finishedAt = now.toISOString();
  state.error = message.slice(0, 300);
  state.leaseUntil = null;
  console.error(JSON.stringify({ event: 'backup_failed', id: state.id, trigger: state.trigger, error: state.error }));
  const db = getDb(d1);
  try {
    await appendAudit(db, null, 'ops.backup', 'backups', state.id, `Backup ${state.id} failed: ${state.error}`, {
      trigger: state.trigger,
      status: 'FAILED',
    });
    // At most one email per founder per day, however many runs fail (event_key dedupe).
    const day = state.finishedAt.slice(0, 10);
    const emails = await founderEmails(d1, env);
    await enqueueNotifications(
      db,
      emails.map((email) => ({
        channel: 'EMAIL' as const,
        template: 'ops.backup_failed',
        entityId: state.id,
        email,
        eventKey: `ops.backup_failed|${day}|${email}`,
      })),
    );
  } catch (err) {
    console.error(JSON.stringify({ event: 'backup_failed_report_error', error: (err as Error).message }));
  }
}

/**
 * Does one bounded piece of the running backup (if any), finishing it when the last table is read.
 * Safe to call from any number of overlapping invocations: only the holder of the lease works.
 */
export async function stepBackup(
  env: Env,
  d1: D1Database,
  opts: { now?: Date; maxFiles?: number; rowsPerFile?: number } = {},
): Promise<StepResult | null> {
  const now = opts.now ?? new Date();
  const maxFiles = opts.maxFiles ?? BACKUP_MAX_FILES_PER_STEP;
  const rowsPerFile = opts.rowsPerFile ?? BACKUP_ROWS_PER_FILE;
  const { raw, state } = await readState(d1);
  if (!raw || !state || state.status !== 'RUNNING') return null;
  if (state.leaseUntil && Date.parse(state.leaseUntil) > now.getTime()) return null; // another step is working

  const bucket = env.BACKUPS;
  // Take the lease (and count the attempt, so a step that is always killed ends in FAILED).
  state.stepAttempts += 1;
  state.leaseUntil = new Date(now.getTime() + BACKUP_LEASE_MS).toISOString();
  if (!bucket || state.stepAttempts > BACKUP_MAX_STEP_ATTEMPTS) {
    const reason = !bucket ? 'The BACKUPS bucket is no longer bound.' : 'Backup steps kept stopping before saving.';
    await finishFailed(env, d1, state, reason, now);
    await casState(d1, raw, state);
    return { id: state.id, status: 'FAILED', filesWritten: 0, finished: true };
  }
  let leased = await casState(d1, raw, state);
  if (!leased) return null; // lost the race to another invocation

  let filesWritten = 0;
  try {
    const key = await loadBackupKey(env.BACKUP_ENCRYPTION_KEY);
    if ((key?.fingerprint ?? null) !== state.keyFingerprint) {
      throw new BackupConfigError('BACKUP_ENCRYPTION_KEY changed while the backup was running.');
    }
    let queries = 0;
    let rowsRead = 0;
    while (
      state.tableIndex < state.tables.length &&
      filesWritten < maxFiles &&
      queries < BACKUP_MAX_QUERIES_PER_STEP &&
      rowsRead < BACKUP_MAX_ROWS_PER_STEP
    ) {
      const table = state.tables[state.tableIndex]!;
      const cols = table.columns.map(quoteIdent).join(', ');
      const rows = await d1
        .prepare(`SELECT rowid, ${cols} FROM ${quoteIdent(table.name)} WHERE rowid > ? ORDER BY rowid LIMIT ?`)
        .bind(state.lastRowid, rowsPerFile)
        .raw<unknown[]>();
      queries++;
      rowsRead += rows.length;
      if (rows.length) {
        const entry = await writeChunk(
          bucket,
          state,
          table,
          rows.map((r) => r.slice(1)),
          key,
        );
        state.files[table.name]!.push(entry);
        state.rowCounts[table.name] = (state.rowCounts[table.name] ?? 0) + rows.length;
        state.lastRowid = Number(rows[rows.length - 1]![0]);
        filesWritten++;
      }
      if (rows.length < rowsPerFile) {
        state.tableIndex += 1;
        state.lastRowid = 0;
      }
    }

    let finished = false;
    if (state.tableIndex >= state.tables.length) {
      const finishedAt = new Date().toISOString();
      const manifest = buildManifest(state, finishedAt);
      await bucket.put(`${state.prefix}manifest.json`, JSON.stringify(manifest, null, 2), {
        httpMetadata: { contentType: 'application/json' },
      });
      const pruned = await pruneBackups(bucket, backupRoot(state.environment), state.id);
      state.status = 'DONE';
      state.finishedAt = finishedAt;
      state.totals = manifest.totals;
      state.error = null;
      finished = true;
      const kb = Math.ceil(manifest.totals.bytes / 1024);
      console.log(
        JSON.stringify({ event: 'backup_done', id: state.id, trigger: state.trigger, ...manifest.totals, pruned }),
      );
      await appendAudit(
        getDb(d1),
        null,
        'ops.backup',
        'backups',
        state.id,
        `Backup ${state.id} completed: ${manifest.totals.rows} rows in ${manifest.totals.files} files (${kb} KB)` +
          (pruned.length ? `; removed ${pruned.length} older` : ''),
        { trigger: state.trigger, status: 'DONE', totals: manifest.totals, pruned, encrypted: !!state.keyFingerprint },
      );
    } else {
      console.log(
        JSON.stringify({
          event: 'backup_step',
          id: state.id,
          filesWritten,
          tablesDone: state.tableIndex,
          tablesTotal: state.tables.length,
        }),
      );
    }
    state.leaseUntil = null;
    state.stepAttempts = 0;
    if (!(await casState(d1, leased, state))) {
      console.error(JSON.stringify({ event: 'backup_state_conflict', id: state.id }));
    }
    return { id: state.id, status: state.status, filesWritten, finished };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    state.failures += 1;
    state.error = message.slice(0, 300);
    state.leaseUntil = null;
    if (state.failures >= BACKUP_MAX_FAILURES || err instanceof BackupConfigError) {
      await finishFailed(env, d1, state, message, now);
    } else {
      console.error(JSON.stringify({ event: 'backup_step_failed', id: state.id, error: state.error }));
    }
    leased = await casState(d1, leased, state);
    return {
      id: state.id,
      status: state.status,
      filesWritten,
      finished: (state.status as BackupState['status']) === 'FAILED',
    };
  }
}

/** Steps until the run is no longer RUNNING (tests and local tools; the Worker relies on the cron). */
export async function runBackupToCompletion(
  env: Env,
  d1: D1Database,
  opts: { maxSteps?: number; maxFiles?: number; rowsPerFile?: number; now?: Date } = {},
): Promise<StepResult | null> {
  let last: StepResult | null = null;
  for (let i = 0; i < (opts.maxSteps ?? 1000); i++) {
    const r = await stepBackup(env, d1, opts);
    if (!r) return last;
    last = r;
    if (r.finished) return r;
  }
  return last;
}

/** Cron string that starts a backup now (wrangler dev /__scheduled?cron=... only; tests). */
export const BACKUP_CRON = '0 4 * * 0';

/**
 * The cron entry point (scheduled.ts): on Sunday from 04:00 UTC claims the week and starts a run;
 * on every tick continues a running backup by one step.
 */
export async function runScheduledBackup(env: Env, d1: D1Database, opts: { now?: Date; force?: boolean } = {}) {
  const now = opts.now ?? new Date();
  if (opts.force || (await claimWeeklyBackup(d1, now))) {
    if (!env.BACKUPS) {
      console.warn(
        JSON.stringify({ event: 'backup_skipped', reason: 'No R2 bucket bound as BACKUPS (see docs/BACKUPS.md).' }),
      );
      return null;
    }
    try {
      const res = await startBackup(env, d1, { trigger: 'scheduled', now });
      if (!res.started) console.log(JSON.stringify({ event: 'backup_not_started', reason: res.reason }));
    } catch (err) {
      // Bad encryption key etc.: record it as a failed run so founders hear about it.
      const message = (err as Error).message;
      console.error(JSON.stringify({ event: 'backup_start_failed', error: message }));
      const { raw, state } = await readState(d1);
      if (state?.status !== 'RUNNING') {
        const failed = emptyState(env, now);
        await finishFailed(env, d1, failed, message, now);
        await casState(d1, raw, failed);
      }
      return null;
    }
  }
  if (!env.BACKUPS) return null;
  return stepBackup(env, d1, { now });
}

function emptyState(env: Env, now: Date): BackupState {
  const environment = env.APP_ENV || 'production';
  return {
    v: 1,
    id: backupStamp(now),
    prefix: `${backupRoot(environment)}${backupStamp(now)}/`,
    environment,
    trigger: 'scheduled',
    status: 'RUNNING',
    startedAt: now.toISOString(),
    finishedAt: null,
    startedById: null,
    startedByName: null,
    keyFingerprint: null,
    schemaVersion: null,
    migrations: [],
    tables: [],
    triggers: [],
    tableIndex: 0,
    lastRowid: 0,
    rowCounts: {},
    files: {},
    leaseUntil: null,
    stepAttempts: 0,
    failures: 0,
    error: null,
  };
}

// ── Listing (GET /api/ops/backups) ───────────────────────────────────────────

function toRunDTO(s: BackupState): BackupRunDTO {
  return {
    id: s.id,
    status: s.status,
    trigger: s.trigger,
    startedAt: s.startedAt,
    finishedAt: s.finishedAt,
    startedByName: s.startedByName,
    tablesDone: Math.min(s.tableIndex, s.tables.length),
    tablesTotal: s.tables.length,
    rows: Object.values(s.rowCounts).reduce((n, r) => n + r, 0),
    error: s.error,
  };
}

/** Newest first; reads at most `limit` manifests. */
export async function listBackups(
  env: Env,
  d1: D1Database,
  limit = BACKUP_RETENTION_COUNT + 3,
): Promise<BackupListDTO> {
  const environment = env.APP_ENV || 'production';
  const { state } = await readState(d1);
  const base: BackupListDTO = {
    configured: !!env.BACKUPS,
    environment,
    schedule: BACKUP_SCHEDULE_TEXT,
    retentionCount: BACKUP_RETENTION_COUNT,
    encryption: !!env.BACKUP_ENCRYPTION_KEY?.trim(),
    current: state ? toRunDTO(state) : null,
    backups: [],
  };
  const bucket = env.BACKUPS;
  if (!bucket) return base;
  const root = backupRoot(environment);
  const folders = (await listFolders(bucket, root)).reverse().slice(0, limit);
  for (const folder of folders) {
    const id = folder.slice(root.length, -1);
    const obj = await bucket.get(`${folder}manifest.json`);
    let manifest: BackupManifest | null = null;
    if (obj) {
      try {
        const parsed = JSON.parse(await obj.text()) as BackupManifest;
        // A manifest this code did not write (or a damaged one) is listed as incomplete.
        manifest = parsed?.format === BACKUP_FORMAT && parsed.totals && Array.isArray(parsed.tables) ? parsed : null;
      } catch {
        manifest = null;
      }
    }
    const summary: BackupSummaryDTO = manifest
      ? {
          id,
          status: 'COMPLETE',
          startedAt: manifest.startedAt,
          finishedAt: manifest.finishedAt,
          trigger: manifest.trigger,
          sizeBytes: manifest.totals.bytes,
          files: manifest.totals.files,
          totalRows: manifest.totals.rows,
          tables: manifest.tables.map((t) => ({ name: t.name, rows: t.rows })),
          encrypted: !!manifest.encryption,
          schemaVersion: manifest.schemaVersion,
        }
      : {
          id,
          status: 'INCOMPLETE',
          startedAt: stampToIso(id),
          finishedAt: null,
          trigger: state?.id === id ? state.trigger : null,
          sizeBytes: null,
          files: null,
          totalRows: null,
          tables: [],
          encrypted: state?.id === id ? !!state.keyFingerprint : false,
          schemaVersion: null,
        };
    base.backups.push(summary);
  }
  return base;
}
