/**
 * Restore round trip (docs/BACKUPS.md "Restore"): a populated database is backed up to a fake R2,
 * read back with scripts/backup-restore-lib.mjs (the code scripts/restore-backup.mjs runs), and the
 * generated SQL is applied to a fresh database with the same migrations. Every table must match
 * row for row, and slot counters (owned by triggers) must come out right.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Env } from '../env';
import { createTestDb, seedTestData, TEST_IDS } from '../test-helpers';
import { FakeR2 } from '../test-r2';
import { backupRoot, runBackupToCompletion, startBackup, type BackupManifest } from './backup';
import { generateRestoreSql, readBackup } from '../../../scripts/backup-restore-lib.mjs';

const KEY = Buffer.alloc(32, 3).toString('base64');
const MIGRATIONS = readdirSync(fileURLToPath(new URL('../../../migrations/', import.meta.url)))
  .filter((f) => f.endsWith('.sql'))
  .sort();

type Db = { db: D1Database; close: () => void };
const opened: Db[] = [];

async function freshDb(migrations = MIGRATIONS): Promise<D1Database> {
  const t = await createTestDb();
  opened.push(t);
  // What `wrangler d1 migrations apply` leaves behind (createTestDb runs the SQL directly).
  await t.db.exec(
    'CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)',
  );
  for (const name of migrations) await t.db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name).run();
  return t.db;
}

const run = (db: D1Database, sql: string, ...args: unknown[]) =>
  db
    .prepare(sql)
    .bind(...args)
    .run();

async function insertUser(db: D1Database, id: string, email: string, role = 'CANDIDATE') {
  await run(
    db,
    `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'ACTIVE', 'Asia/Kolkata', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z')`,
    id,
    email,
    `Name of ${id}`,
    role,
  );
}

let slotSeq = 0;
async function insertSlot(db: D1Database, id: string, startUtc: string, capacity: number) {
  const start = new Date(startUtc);
  const end = new Date(start.getTime() + 3600_000);
  await run(
    db,
    `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at)
     VALUES (?, ?, ?, ?, 60, 15, ?, 0, 'INTERVIEW', ?, 'OPEN', ?, '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z')`,
    id,
    startUtc.slice(0, 10),
    start.toISOString(),
    end.toISOString(),
    capacity,
    `Slot ${++slotSeq}`,
    new Date(start.getTime() - 86400_000).toISOString(),
  );
}

async function insertBooking(
  db: D1Database,
  id: string,
  slotId: string,
  candidateId: string,
  from: string | null = null,
) {
  await run(
    db,
    `INSERT INTO bookings (id, slot_id, candidate_id, interviewer_id, status, idempotency_key, rescheduled_from_id, topic_note)
     VALUES (?, ?, ?, ?, 'CONFIRMED', ?, ?, ?)`,
    id,
    slotId,
    candidateId,
    TEST_IDS.INTERVIEWER_ID,
    `idem-${id}`,
    from,
    `Topic with 'quotes', a ; semicolon\nand a new line — ünïcode`,
  );
}

/** A database with the awkward cases: chains, merges, aliases, a full slot, a too-many-bookings candidate. */
async function populate(db: D1Database) {
  await seedTestData(db);
  // Users: one merged into an account created after it (self reference pointing forward).
  await insertUser(db, 'usr_old', 'old@test.com');
  await insertUser(db, 'usr_c2', 'c2@test.com');
  await insertUser(db, 'usr_c3', 'c3@test.com');
  await insertUser(db, 'usr_keep', 'keep@test.com');
  await run(
    db,
    `UPDATE users SET merged_into_id = 'usr_keep', merged_at = '2026-03-01T00:00:00Z', status = 'SUSPENDED' WHERE id = 'usr_old'`,
  );
  await run(
    db,
    `INSERT INTO user_email_aliases (email, user_id, source_user_id, created_by) VALUES ('old-alias@test.com', 'usr_keep', 'usr_old', ?)`,
    TEST_IDS.FOUNDER_ID,
  );
  await run(
    db,
    `INSERT INTO account_merges (id, keep_id, remove_id, actor_id, removed_email, summary) VALUES ('mrg_1', 'usr_keep', 'usr_old', ?, 'old@test.com', '{"moved":3}')`,
    TEST_IDS.FOUNDER_ID,
  );

  await insertSlot(db, 'slt_future_a', '2030-01-05T04:30:00Z', 2);
  await insertSlot(db, 'slt_future_b', '2030-01-05T06:00:00Z', 1);
  await insertSlot(db, 'slt_past', '2025-01-04T04:30:00Z', 3);

  // A candidate with two future CONFIRMED bookings while the limit was 2, then the limit lowered to 1:
  // trg_bookings_active_limit would reject the second on restore unless the restore handles it.
  await run(
    db,
    `INSERT INTO system_settings (key, value, updated_by) VALUES ('maxActiveBookingsPerCandidate', '2', 'test')`,
  );
  await insertBooking(db, 'bkg_1', 'slt_future_a', 'usr_c2');
  await insertBooking(db, 'bkg_2', 'slt_future_b', 'usr_c2'); // fills slt_future_b (capacity 1)
  await run(db, `UPDATE system_settings SET value = '1' WHERE key = 'maxActiveBookingsPerCandidate'`);

  // Reschedule chain: the newer booking references the older one, and the older one is cancelled.
  await insertBooking(db, 'bkg_old', 'slt_past', 'usr_c3');
  await insertBooking(db, 'bkg_new', 'slt_future_a', 'usr_c3', 'bkg_old');
  await run(db, `UPDATE bookings SET status = 'RESCHEDULED' WHERE id = 'bkg_old'`);
  await insertBooking(db, 'bkg_done', 'slt_past', TEST_IDS.CANDIDATE_ID);
  await run(db, `UPDATE bookings SET status = 'COMPLETED', attendance = 'PRESENT' WHERE id = 'bkg_done'`);
  await run(
    db,
    `INSERT INTO evaluations (id, booking_id, interviewer_id, criteria_scores, overall_score, outcome, private_notes, candidate_feedback, is_published)
     VALUES ('evl_1', 'bkg_done', ?, '[{"criterionId":"x","score":4}]', 4.25, 'YES', 'private', 'Well done', 1)`,
    TEST_IDS.INTERVIEWER_ID,
  );
  for (let i = 0; i < 7; i++) {
    await run(
      db,
      `INSERT INTO audit_logs (id, timestamp_utc, actor_id, actor_role, action, entity_type, entity_id, summary, diff_sanitized, severity)
       VALUES (?, ?, 'system', 'SYSTEM', 'auth.login', 'users', 'u', ?, '{}', 'MEDIUM')`,
      `aud_${i}`,
      `2026-03-0${i + 1}T00:00:00Z`,
      `Login ${i}`,
    );
  }
}

async function tableNames(db: D1Database): Promise<string[]> {
  const r = await db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name <> 'd1_migrations' ORDER BY name`,
    )
    .all<{ name: string }>();
  return r.results.map((x) => x.name);
}

async function dump(db: D1Database, table: string): Promise<string[]> {
  const r = await db.prepare(`SELECT * FROM "${table}"`).all();
  return r.results
    .filter((row) => !(table === 'system_settings' && (row as { key: string }).key === 'backupState'))
    .map((row) => JSON.stringify(row))
    .sort();
}

/** Back up `source` into a fake R2 and read it back with the restore library. */
async function backupAndRead(source: D1Database, opts: { key?: string; readKey?: string } = {}) {
  const r2 = new FakeR2();
  const env = {
    DB: source,
    APP_ENV: 'test',
    FOUNDER_EMAIL: '',
    BACKUPS: r2.asBucket(),
    BACKUP_ENCRYPTION_KEY: opts.key,
  } as Env;
  const started = await startBackup(env, source, { trigger: 'manual' });
  expect(started.started).toBe(true);
  // Small files and steps so the restore reads many files.
  expect(await runBackupToCompletion(env, source, { maxFiles: 3, rowsPerFile: 2 })).toMatchObject({ status: 'DONE' });
  const prefix = `${backupRoot('test')}${started.started ? started.state.id : ''}/`;
  const manifest = JSON.parse(await (await r2.get(`${prefix}manifest.json`))!.text()) as BackupManifest;
  const readFile = async (name: string) => new Uint8Array(await (await r2.get(prefix + name))!.arrayBuffer());
  const tables = await readBackup(manifest, readFile, { keyBase64: opts.readKey ?? opts.key });
  return { r2, prefix, manifest, tables, readFile };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  while (opened.length) opened.pop()!.close();
});

describe('backup → restore round trip', () => {
  it('restores every table row for row into a fresh database, with correct slot counters', async () => {
    const source = await freshDb();
    await populate(source);
    const names = await tableNames(source);
    // As it was when backed up (the run itself then writes its audit entry and progress row).
    const snapshot = new Map<string, string[]>();
    for (const t of names) snapshot.set(t, await dump(source, t));
    const { manifest, tables } = await backupAndRead(source);
    expect(manifest.schemaVersion).toBe(MIGRATIONS.at(-1));
    expect(manifest.migrations.map((m) => m.name)).toEqual(MIGRATIONS);

    const sql = generateRestoreSql(manifest, tables);
    const target = await freshDb();
    await target.exec(sql);

    expect(names.length).toBeGreaterThan(15);
    expect(await tableNames(target)).toEqual(names);
    for (const t of names)
      expect({ table: t, rows: await dump(target, t) }).toEqual({ table: t, rows: snapshot.get(t) });
    expect(snapshot.get('bookings')).toHaveLength(5);

    const slots = await target
      .prepare(`SELECT id, booked_count, status FROM interview_slots ORDER BY id`)
      .all<{ id: string; booked_count: number; status: string }>();
    const byId = Object.fromEntries(slots.results.map((s) => [s.id, s]));
    expect(byId.slt_future_a).toMatchObject({ booked_count: 2, status: 'FULL' }); // bkg_1 + bkg_new
    expect(byId.slt_future_b).toMatchObject({ booked_count: 1, status: 'FULL' });
    expect(byId.slt_past).toMatchObject({ booked_count: 1 }); // bkg_done keeps its seat, bkg_old released

    // The guard trigger is back, and the counter triggers still work on the restored database.
    const trig = await target
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_bookings_active_limit'`)
      .first();
    expect(trig).toBeTruthy();
    await run(target, `UPDATE bookings SET status = 'CANCELLED' WHERE id = 'bkg_2'`);
    expect(
      await target.prepare(`SELECT booked_count, status FROM interview_slots WHERE id = 'slt_future_b'`).first(),
    ).toEqual({
      booked_count: 0,
      status: 'OPEN',
    });
    expect(await target.prepare('PRAGMA foreign_key_check').all()).toMatchObject({ results: [] });
    // The guard table is gone; the backup's own progress row was not restored.
    expect(await target.prepare(`SELECT name FROM sqlite_master WHERE name = '_restore_guard'`).first()).toBeNull();
    expect(await target.prepare(`SELECT 1 FROM system_settings WHERE key = 'backupState'`).first()).toBeNull();
  });

  it('round-trips an encrypted backup, and refuses the wrong key or a changed file', async () => {
    const source = await freshDb();
    await populate(source);
    const { manifest, tables, readFile } = await backupAndRead(source, { key: KEY });
    expect(manifest.encryption?.algorithm).toBe('AES-256-GCM');
    const target = await freshDb();
    await target.exec(generateRestoreSql(manifest, tables));
    expect(await dump(target, 'users')).toEqual(await dump(source, 'users'));

    await expect(readBackup(manifest, readFile, {})).rejects.toThrow(/encrypted/);
    await expect(readBackup(manifest, readFile, { keyBase64: Buffer.alloc(32, 9).toString('base64') })).rejects.toThrow(
      /fingerprint/,
    );
    const tampered = async (name: string) => {
      const b = await readFile(name);
      if (name.startsWith('users.')) b[b.length - 1] = (b[b.length - 1] ?? 0) ^ 1;
      return b;
    };
    await expect(readBackup(manifest, tampered, { keyBase64: KEY })).rejects.toThrow(/checksum/);
  });

  it('refuses a non-empty target (unless forced) and a target at another schema version', async () => {
    const source = await freshDb();
    await populate(source);
    const { manifest, tables } = await backupAndRead(source);
    const sql = generateRestoreSql(manifest, tables);

    const target = await freshDb();
    await target.exec(sql);
    const before = await dump(target, 'bookings');
    await expect(target.exec(sql)).rejects.toThrow(
      /CHECK constraint failed: restore refused: the target database is not empty/,
    );
    expect(await dump(target, 'bookings')).toEqual(before); // nothing written by the refused run

    const older = await freshDb(MIGRATIONS.slice(0, -1));
    await expect(older.exec(sql)).rejects.toThrow(
      /restore refused: the target must have exactly the backup's \d+ migrations/,
    );
    expect(await older.prepare('SELECT COUNT(*) AS n FROM users').first()).toEqual({ n: 0 });

    // --force skips only the emptiness check: an emptied target with leftover settings is fine.
    const emptied = await freshDb();
    await run(
      emptied,
      `INSERT INTO system_settings (key, value, updated_by) VALUES ('retentionLastRunAt', 'x', 'system')`,
    );
    await emptied.exec(generateRestoreSql(manifest, tables, { force: true }));
    expect(await dump(emptied, 'users')).toEqual(await dump(source, 'users'));
  });

  it('detects a manifest whose row counts do not match the files', async () => {
    const source = await freshDb();
    await populate(source);
    const { manifest, readFile } = await backupAndRead(source);
    const broken = structuredClone(manifest);
    broken.tables.find((t) => t.name === 'users')!.rows += 1;
    await expect(readBackup(broken, readFile)).rejects.toThrow(/users: .* rows read/);
    await expect(readBackup({ ...manifest, format: 'other' }, readFile)).rejects.toThrow(/Not a mentorship-platform/);
  });
});
