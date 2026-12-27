// Reading a database backup (docs/BACKUPS.md) and turning it into SQL for `wrangler d1 execute --file`.
// Used by scripts/restore-backup.mjs and by the round-trip test (api/src/services/backup-restore.test.ts).
// No dependencies beyond Node (>= 22): node:zlib and Web Crypto.
/* global TextDecoder, TextEncoder, Buffer */
import { gunzipSync } from 'node:zlib';
import { webcrypto } from 'node:crypto';

const subtle = webcrypto.subtle;

export const SUPPORTED_FORMAT = 'mentorship-backup';
export const SUPPORTED_FORMAT_VERSION = 1;

/**
 * Tables whose columns are owned by triggers (migrations/0004_slot_counter_triggers.sql): a slot is
 * inserted with booked_count 0, the bookings inserted after it let the triggers count, and then its
 * status and updated_at (which the triggers touch) are set back to the backed-up values.
 */
export const RESTORE_RULES = {
  interview_slots: { insertOverrides: { booked_count: 0 }, restoreAfter: ['status', 'updated_at'], key: 'id' },
};

/**
 * Guard triggers dropped while restoring and recreated (from the manifest's own SQL) afterwards.
 * trg_bookings_active_limit compares against the current time and the current setting, so rows that
 * were valid when written could be rejected today.
 */
export const DISABLED_TRIGGERS = ['trg_bookings_active_limit'];

/** Tables not counted by the "target must be empty" check, restored with INSERT OR REPLACE. */
export const REPLACE_TABLES = ['system_settings'];

/**
 * Rows never restored: the backup run's own progress row. Restoring it would make the restored
 * database's cron 'continue' that run and overwrite the backup it came from.
 */
export const SKIP_ROWS = { system_settings: { column: 'key', values: ['backupState'] } };

/** Counts as seat-holding for slot counters (same rule as the triggers). */
const RELEASED = ['CANCELLED', 'RESCHEDULED'];

const q = (name) => `"${String(name).replace(/"/g, '""')}"`;

export function sha256Hex(bytes) {
  return subtle.digest('SHA-256', bytes).then((buf) => Buffer.from(buf).toString('hex'));
}

/** Imports BACKUP_ENCRYPTION_KEY (base64, 32 bytes); returns the key and its manifest fingerprint. */
export async function importBackupKey(base64) {
  const bytes = Buffer.from(String(base64 ?? '').trim(), 'base64');
  if (bytes.length !== 32) throw new Error('The backup key must be base64 of exactly 32 bytes.');
  const key = await subtle.importKey('raw', bytes, 'AES-GCM', false, ['decrypt']);
  return { key, fingerprint: (await sha256Hex(bytes)).slice(0, 16) };
}

export function checkManifest(manifest) {
  if (!manifest || manifest.format !== SUPPORTED_FORMAT) throw new Error('Not a mentorship-platform backup manifest.');
  if (manifest.formatVersion !== SUPPORTED_FORMAT_VERSION) {
    throw new Error(`Backup format version ${manifest.formatVersion} is not supported by this script.`);
  }
  if (!Array.isArray(manifest.tables)) throw new Error('The manifest has no table list.');
}

function decodeValue(v) {
  if (v && typeof v === 'object' && typeof v.$b64 === 'string') return Buffer.from(v.$b64, 'base64');
  return v;
}

/**
 * Reads and verifies every file of a backup: sha256 against the manifest, decryption (AES-256-GCM,
 * file name as AAD), gzip, column count per row, and row count per table.
 * `readFile(name)` returns the file's bytes (name relative to the backup folder).
 * Returns the tables in restore (parents-first) order with their rows.
 */
export async function readBackup(manifest, readFile, { keyBase64 } = {}) {
  checkManifest(manifest);
  let key = null;
  if (manifest.encryption) {
    if (!keyBase64) throw new Error('This backup is encrypted: provide BACKUP_ENCRYPTION_KEY (or --key-file).');
    const imported = await importBackupKey(keyBase64);
    if (imported.fingerprint !== manifest.encryption.keyFingerprint) {
      throw new Error('This is not the key the backup was encrypted with (fingerprint mismatch).');
    }
    key = imported.key;
  }
  const out = [];
  for (const table of manifest.tables) {
    const rows = [];
    for (const file of table.files) {
      const stored = new Uint8Array(await readFile(file.name));
      const actual = await sha256Hex(stored);
      if (actual !== file.sha256) throw new Error(`${file.name}: checksum mismatch (damaged or changed file).`);
      let gz = stored;
      if (key) {
        const iv = stored.subarray(0, 12);
        const additionalData = new TextEncoder().encode(file.name);
        gz = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, stored.subarray(12)));
      }
      const text = new TextDecoder().decode(gunzipSync(gz));
      const lines = text.split('\n').filter((l) => l.length > 0);
      if (lines.length !== file.rows)
        throw new Error(`${file.name}: has ${lines.length} rows, manifest says ${file.rows}.`);
      for (const line of lines) {
        const row = JSON.parse(line);
        if (!Array.isArray(row) || row.length !== table.columns.length) {
          throw new Error(`${file.name}: a row does not match the ${table.columns.length} columns of ${table.name}.`);
        }
        rows.push(row.map(decodeValue));
      }
    }
    if (rows.length !== table.rows)
      throw new Error(`${table.name}: ${rows.length} rows read, manifest says ${table.rows}.`);
    out.push({ ...table, data: rows });
  }
  return out;
}

export function sqlLiteral(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof Uint8Array) return `X'${Buffer.from(v).toString('hex')}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

/** Rows of a self-referencing table ordered so a referenced row comes first (e.g. bookings.rescheduled_from_id). */
function orderSelfReferences(table) {
  const selfFks = table.foreignKeys.filter((fk) => fk.table === table.name);
  if (!selfFks.length) return table.data;
  const idx = (col) => table.columns.indexOf(col);
  const out = [];
  const state = new Map(); // row index -> 1 visiting, 2 done
  const lookups = selfFks.map((fk) => {
    const from = idx(fk.from);
    const to = idx(fk.to ?? 'id');
    const byKey = new Map(table.data.map((r, i) => [r[to], i]));
    return { from, byKey };
  });
  const visit = (i) => {
    if (state.get(i)) return;
    state.set(i, 1);
    for (const { from, byKey } of lookups) {
      const parent = byKey.get(table.data[i][from]);
      if (parent !== undefined && parent !== i && !state.get(parent)) visit(parent);
    }
    state.set(i, 2);
    out.push(table.data[i]);
  };
  for (let i = 0; i < table.data.length; i++) visit(i);
  return out;
}

/**
 * A check that stops execution when `expr` is false: a one-row insert into a table whose CHECK
 * constraint is named after the message, so the error reads "CHECK constraint failed: <message>".
 */
function guard(message, expr) {
  return [
    'DROP TABLE IF EXISTS _restore_guard;',
    `CREATE TABLE _restore_guard (ok INTEGER NOT NULL CONSTRAINT ${q(message)} CHECK (ok = 1));`,
    `INSERT INTO _restore_guard (ok) VALUES (${expr});`,
  ];
}

/** Multi-row INSERTs, each statement kept well under D1's 100 KB statement limit. */
function insertStatements(verb, table, rows, overrides) {
  const cols = table.columns;
  const head = `${verb} INTO ${q(table.name)} (${cols.map(q).join(', ')}) VALUES\n`;
  const out = [];
  let batch = [];
  let size = 0;
  for (const row of rows) {
    const values = `(${cols.map((c, i) => sqlLiteral(c in overrides ? overrides[c] : row[i])).join(', ')})`;
    if (batch.length && (size + values.length > 50_000 || batch.length >= 100)) {
      out.push(head + batch.join(',\n') + ';');
      batch = [];
      size = 0;
    }
    batch.push(values);
    size += values.length + 2;
  }
  if (batch.length) out.push(head + batch.join(',\n') + ';');
  return out;
}

/**
 * The SQL that restores `tables` (from readBackup) into a database that already has the same
 * migrations applied. It refuses (a CHECK constraint fails, so execution stops before any data is
 * written) when the target's migrations differ from the backup's, or, unless `force`, when any table
 * other than system_settings already has rows. After the data it checks row counts and that every
 * slot counter equals its seat-holding bookings.
 */
export function generateRestoreSql(manifest, tables, { force = false } = {}) {
  checkManifest(manifest);
  const lines = [];
  const push = (...s) => lines.push(...s);
  const dataTables = tables.map((t) => t.name);
  push(
    `-- Restore of backup ${manifest.id} (${manifest.environment}), taken ${manifest.startedAt}.`,
    `-- Generated by scripts/restore-backup.mjs. Contains personal data: keep private, delete after use.`,
    `-- Schema version: ${manifest.schemaVersion ?? 'unknown'}. Rows: ${manifest.totals?.rows ?? '?'}.`,
    'PRAGMA defer_foreign_keys = ON;',
  );
  if (manifest.schemaVersion) {
    const n = manifest.migrations.length;
    push(
      `-- The target must have exactly the backup's ${n} migrations, ending with ${manifest.schemaVersion}.`,
      ...guard(
        `restore refused: the target must have exactly the backup's ${n} migrations, ending with ${manifest.schemaVersion}`,
        `(SELECT COUNT(*) FROM d1_migrations) = ${n} AND EXISTS (SELECT 1 FROM d1_migrations WHERE name = ${sqlLiteral(manifest.schemaVersion)})`,
      ),
    );
  }
  if (!force) {
    const counted = dataTables.filter((t) => !REPLACE_TABLES.includes(t));
    if (counted.length) {
      push(
        '-- The target must be empty (run with --force only for a target you emptied yourself).',
        ...guard(
          'restore refused: the target database is not empty',
          `(${counted.map((t) => `(SELECT COUNT(*) FROM ${q(t)})`).join(' + ')}) = 0`,
        ),
      );
    }
  }

  for (const name of DISABLED_TRIGGERS) push(`DROP TRIGGER IF EXISTS ${q(name)};`);

  // system_settings (and any other replace table) first: no foreign keys, read by triggers.
  const ordered = [
    ...tables.filter((t) => REPLACE_TABLES.includes(t.name)),
    ...tables.filter((t) => !REPLACE_TABLES.includes(t.name)),
  ];
  for (const table of ordered) {
    const skip = SKIP_ROWS[table.name];
    const skipIdx = skip ? table.columns.indexOf(skip.column) : -1;
    const rows = skipIdx < 0 ? table.data : table.data.filter((r) => !skip.values.includes(r[skipIdx]));
    if (!rows.length) continue;
    const rule = RESTORE_RULES[table.name];
    const verb = REPLACE_TABLES.includes(table.name) ? 'INSERT OR REPLACE' : 'INSERT';
    push(`-- ${table.name}: ${rows.length} rows`);
    push(...insertStatements(verb, table, orderSelfReferences({ ...table, data: rows }), rule?.insertOverrides ?? {}));
  }

  // Columns the counter triggers touched while bookings were inserted go back to the backed-up values.
  for (const table of ordered) {
    const rule = RESTORE_RULES[table.name];
    if (!rule || !table.data.length) continue;
    const keyIdx = table.columns.indexOf(rule.key);
    const cols = rule.restoreAfter.filter((c) => table.columns.includes(c));
    if (keyIdx < 0 || !cols.length) continue;
    push(`-- ${table.name}: restore ${cols.join(', ')} (changed by the counter triggers)`);
    for (const row of table.data) {
      const sets = cols.map((c) => `${q(c)} = ${sqlLiteral(row[table.columns.indexOf(c)])}`).join(', ');
      push(`UPDATE ${q(table.name)} SET ${sets} WHERE ${q(rule.key)} = ${sqlLiteral(row[keyIdx])};`);
    }
  }

  for (const name of DISABLED_TRIGGERS) {
    const trig = manifest.triggers?.find((t) => t.name === name);
    if (trig) push(`${trig.sql.trim().replace(/;?$/, ';')}`);
  }

  push('-- Checks: every table has the backed-up number of rows; slot counters match the bookings.');
  for (const table of tables) {
    if (REPLACE_TABLES.includes(table.name)) continue;
    push(
      ...guard(
        `check failed: ${table.name} should have ${table.data.length} rows`,
        `(SELECT COUNT(*) FROM ${q(table.name)}) = ${table.data.length}`,
      ),
    );
  }
  if (dataTables.includes('interview_slots') && dataTables.includes('bookings')) {
    push(
      ...guard(
        'check failed: a slot counter does not match its bookings',
        `NOT EXISTS (SELECT 1 FROM interview_slots s WHERE s.booked_count <> (SELECT COUNT(*) FROM bookings b WHERE b.slot_id = s.id AND b.status NOT IN (${RELEASED.map(sqlLiteral).join(', ')})))`,
      ),
    );
  }
  push('DROP TABLE IF EXISTS _restore_guard;', '');
  return lines.join('\n');
}
