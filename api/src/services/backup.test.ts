import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { createTestDb, seedTestData } from '../test-helpers';
import { FakeR2 } from '../test-r2';
import {
  BACKUP_STATE_KEY,
  BACKUP_WEEKLY_KEY,
  backupRoot,
  backupStamp,
  claimWeeklyBackup,
  decryptBytes,
  encryptBytes,
  gunzip,
  gzip,
  listBackups,
  loadBackupKey,
  pruneBackups,
  restoreOrder,
  runBackupToCompletion,
  runScheduledBackup,
  sha256Hex,
  startBackup,
  stampToIso,
  stepBackup,
  type BackupManifest,
} from './backup';

const KEY = Buffer.alloc(32, 7).toString('base64');

let db: D1Database;
let close: () => void;
let r2: FakeR2;

function makeEnv(over: Partial<Env> = {}): Env {
  return {
    DB: db,
    APP_ENV: 'test',
    CORS_ORIGIN: '*',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    SESSION_SECRET: 'x'.repeat(32),
    OTP_PEPPER: 'pepper',
    FOUNDER_EMAIL: 'founder@test.com',
    RESEND_API_KEY: '',
    BACKUPS: r2.asBucket(),
    ...over,
  };
}

async function count(table: string): Promise<number> {
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return r?.n ?? 0;
}

async function manifestOf(id: string): Promise<BackupManifest> {
  const obj = await r2.get(`${backupRoot('test')}${id}/manifest.json`);
  return JSON.parse(await obj!.text()) as BackupManifest;
}

async function addUsers(n: number) {
  for (let i = 0; i < n; i++) {
    await db
      .prepare(
        `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
         VALUES (?, ?, ?, 'CANDIDATE', 1, 'ACTIVE', 'Asia/Kolkata', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      )
      .bind(`usr_extra${i}`, `extra${i}@test.com`, `Extra ${i}`)
      .run();
  }
}

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  await seedTestData(db);
  r2 = new FakeR2();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  close();
});

describe('backup format helpers', () => {
  it('gzip round-trips and sha256 matches the known vector', async () => {
    const text = 'hello backup\n'.repeat(200);
    const gz = await gzip(new TextEncoder().encode(text));
    expect(gz.byteLength).toBeLessThan(text.length);
    expect(new TextDecoder().decode(await gunzip(gz))).toBe(text);
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('encrypts with AES-GCM bound to the file name, and rejects bad keys', async () => {
    const key = (await loadBackupKey(KEY))!;
    expect(key.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    const plain = new TextEncoder().encode('secret rows');
    const enc = await encryptBytes(key.key, plain, 'users.0000.ndjson.gz.enc');
    expect(enc.byteLength).toBe(12 + plain.byteLength + 16);
    expect(new TextDecoder().decode(await decryptBytes(key.key, enc, 'users.0000.ndjson.gz.enc'))).toBe('secret rows');
    await expect(decryptBytes(key.key, enc, 'bookings.0000.ndjson.gz.enc')).rejects.toThrow();
    expect(await loadBackupKey('')).toBeNull();
    expect(await loadBackupKey(undefined)).toBeNull();
    await expect(loadBackupKey(Buffer.alloc(16).toString('base64'))).rejects.toThrow(/32 bytes/);
    await expect(loadBackupKey('not base64!!')).rejects.toThrow();
  });

  it('names folders by start minute', () => {
    const d = new Date('2026-12-27T04:05:09.123Z');
    expect(backupStamp(d)).toBe('2026-12-27T0405Z');
    expect(backupStamp(d, true)).toBe('2026-12-27T040509Z');
    expect(stampToIso('2026-12-27T0405Z')).toBe('2026-12-27T04:05:00.000Z');
    expect(stampToIso('junk')).toBeNull();
  });

  it('orders tables parents first', () => {
    const order = restoreOrder([
      { name: 'evaluations', columns: [], foreignKeys: [{ from: 'booking_id', table: 'bookings', to: 'id' }] },
      {
        name: 'bookings',
        columns: [],
        foreignKeys: [
          { from: 'candidate_id', table: 'users', to: 'id' },
          { from: 'rescheduled_from_id', table: 'bookings', to: 'id' },
        ],
      },
      { name: 'users', columns: [], foreignKeys: [{ from: 'merged_into_id', table: 'users', to: 'id' }] },
    ]).map((t) => t.name);
    expect(order).toEqual(['users', 'bookings', 'evaluations']);
  });
});

describe('weekly claim', () => {
  it('claims once per Sunday from 04:00 UTC, never on other days', async () => {
    expect(await claimWeeklyBackup(db, new Date('2026-12-26T05:00:00Z'))).toBe(false); // Saturday
    expect(await claimWeeklyBackup(db, new Date('2026-12-27T03:59:00Z'))).toBe(false); // Sunday, too early
    expect(await claimWeeklyBackup(db, new Date('2026-12-27T04:00:00Z'))).toBe(true);
    expect(await claimWeeklyBackup(db, new Date('2026-12-27T04:05:00Z'))).toBe(false);
    expect(await claimWeeklyBackup(db, new Date('2026-12-27T23:55:00Z'))).toBe(false);
    expect(await claimWeeklyBackup(db, new Date('2027-01-03T06:00:00Z'))).toBe(true); // missed 04:00, caught up
    const row = await db.prepare('SELECT value FROM system_settings WHERE key = ?').bind(BACKUP_WEEKLY_KEY).first();
    expect(row).toBeTruthy();
  });

  it('overlapping cron runs start only one backup', async () => {
    const env = makeEnv();
    const sunday = new Date('2026-12-27T04:00:00Z');
    await Promise.all([runScheduledBackup(env, db, { now: sunday }), runScheduledBackup(env, db, { now: sunday })]);
    const folders = new Set(r2.keys().map((k) => k.split('/')[2]));
    expect(folders.size).toBe(1);
    const audits = await db
      .prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ops.backup'`)
      .first<{ n: number }>();
    expect(audits?.n).toBe(1);
  });
});

describe('a backup run', () => {
  it('pages every table into files, resumes across steps and writes a manifest last', async () => {
    await addUsers(5); // 8 users with the seed
    const env = makeEnv();
    const start = await startBackup(env, db, { trigger: 'scheduled', now: new Date('2026-12-27T04:00:00Z') });
    expect(start.started).toBe(true);
    const id = start.started ? start.state.id : '';
    expect(id).toBe('2026-12-27T0400Z');

    // Small pages and steps so the run needs several steps.
    const first = await stepBackup(env, db, { maxFiles: 2, rowsPerFile: 3 });
    expect(first).toMatchObject({ status: 'RUNNING', finished: false, filesWritten: 2 });
    expect(await r2.head(`${backupRoot('test')}${id}/manifest.json`)).toBeNull();
    const done = await runBackupToCompletion(env, db, { maxFiles: 2, rowsPerFile: 3 });
    expect(done).toMatchObject({ status: 'DONE', finished: true });

    const m = await manifestOf(id);
    expect(m.format).toBe('mentorship-backup');
    expect(m.environment).toBe('test');
    expect(m.trigger).toBe('scheduled');
    expect(m.encryption).toBeNull();
    const users = m.tables.find((t) => t.name === 'users')!;
    expect(users.rows).toBe(8);
    expect(users.files.map((f) => f.rows)).toEqual([3, 3, 2]);
    expect(users.columns).toContain('merged_into_id');
    expect(m.tables.find((t) => t.name === 'interview_slots')!.rows).toBe(await count('interview_slots'));
    // Parents first in the manifest; internals excluded.
    const names = m.tables.map((t) => t.name);
    expect(names.indexOf('users')).toBeLessThan(names.indexOf('bookings'));
    expect(names.indexOf('interview_slots')).toBeLessThan(names.indexOf('bookings'));
    expect(names.some((n) => n.startsWith('sqlite_') || n === 'd1_migrations')).toBe(false);
    expect(m.triggers.map((t) => t.name)).toContain('trg_bookings_count_insert');

    // Every file is where the manifest says, with that sha256, and decompresses to its rows.
    for (const t of m.tables) {
      for (const f of t.files) {
        const obj = await r2.get(`${backupRoot('test')}${id}/${f.name}`);
        const bytes = new Uint8Array(await obj!.arrayBuffer());
        expect(await sha256Hex(bytes)).toBe(f.sha256);
        expect(bytes.byteLength).toBe(f.bytes);
        const lines = new TextDecoder()
          .decode(await gunzip(bytes))
          .trim()
          .split('\n');
        expect(lines).toHaveLength(f.rows);
        expect(JSON.parse(lines[0]!)).toHaveLength(t.columns.length);
      }
    }
    expect(m.totals.rows).toBe(m.tables.reduce((n, t) => n + t.rows, 0));

    const audit = await db
      .prepare(`SELECT severity, summary FROM audit_logs WHERE action = 'ops.backup'`)
      .first<{ severity: string; summary: string }>();
    expect(audit?.severity).toBe('MEDIUM');
    expect(audit?.summary).toContain('completed');

    // The progress row is DONE; a second step does nothing.
    expect(await stepBackup(env, db)).toBeNull();
  });

  it('refuses a second run while one is running, and a manual run within the cooldown', async () => {
    const env = makeEnv();
    const now = new Date('2026-12-28T10:00:00Z');
    expect((await startBackup(env, db, { trigger: 'manual', now })).started).toBe(true);
    expect(await startBackup(env, db, { trigger: 'scheduled', now })).toMatchObject({
      started: false,
      reason: 'RUNNING',
    });
    await runBackupToCompletion(env, db);
    expect(await startBackup(env, db, { trigger: 'manual', now: new Date('2026-12-28T10:05:00Z') })).toMatchObject({
      started: false,
      reason: 'COOLDOWN',
    });
    const later = await startBackup(env, db, { trigger: 'manual', now: new Date('2026-12-28T10:11:00Z') });
    expect(later.started).toBe(true);
  });

  it('only one of two overlapping steps works (lease)', async () => {
    const env = makeEnv();
    await startBackup(env, db, { trigger: 'manual' });
    const [a, b] = await Promise.all([stepBackup(env, db), stepBackup(env, db)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const m = await manifestOf((a ?? b)!.id);
    for (const t of m.tables) expect(t.files.length).toBe(t.rows ? Math.ceil(t.rows / 500) : 0);
  });

  it('a step that died is retried after the lease expires', async () => {
    const env = makeEnv();
    const t0 = new Date('2026-12-27T04:00:00Z');
    await startBackup(env, db, { trigger: 'scheduled', now: t0 });
    // Simulate a step that took the lease and was killed before saving.
    const row = await db
      .prepare('SELECT value FROM system_settings WHERE key = ?')
      .bind(BACKUP_STATE_KEY)
      .first<{ value: string }>();
    const state = JSON.parse(row!.value);
    state.leaseUntil = new Date(t0.getTime() + 5 * 60_000).toISOString();
    state.stepAttempts = 1;
    await db
      .prepare('UPDATE system_settings SET value = ? WHERE key = ?')
      .bind(JSON.stringify(state), BACKUP_STATE_KEY)
      .run();
    expect(await stepBackup(env, db, { now: new Date(t0.getTime() + 60_000) })).toBeNull();
    expect(await stepBackup(env, db, { now: new Date(t0.getTime() + 6 * 60_000) })).toMatchObject({ status: 'DONE' });
  });

  it('encrypts files when BACKUP_ENCRYPTION_KEY is set and records the key fingerprint', async () => {
    const env = makeEnv({ BACKUP_ENCRYPTION_KEY: KEY });
    const start = await startBackup(env, db, { trigger: 'manual' });
    await runBackupToCompletion(env, db);
    const m = await manifestOf(start.started ? start.state.id : '');
    const key = (await loadBackupKey(KEY))!;
    expect(m.encryption).toEqual({
      algorithm: 'AES-256-GCM',
      keyFingerprint: key.fingerprint,
      ivBytes: 12,
      aad: 'file-name',
    });
    const f = m.tables.find((t) => t.name === 'users')!.files[0]!;
    expect(f.name).toMatch(/\.ndjson\.gz\.enc$/);
    const obj = await r2.get(`${m.id ? backupRoot('test') + m.id : ''}/${f.name}`);
    const bytes = new Uint8Array(await obj!.arrayBuffer());
    await expect(gunzip(bytes)).rejects.toThrow(); // not readable without the key
    const text = new TextDecoder().decode(await gunzip(await decryptBytes(key.key, bytes, f.name)));
    expect(text).toContain('founder@test.com');
    expect(JSON.stringify(m)).not.toContain(KEY);
  });

  it('a malformed encryption key fails the run instead of writing plaintext', async () => {
    const env = makeEnv({ BACKUP_ENCRYPTION_KEY: 'short' });
    await runScheduledBackup(env, db, { now: new Date('2026-12-27T04:00:00Z') });
    expect(r2.keys()).toEqual([]);
    const list = await listBackups(env, db);
    expect(list.current).toMatchObject({ status: 'FAILED' });
    expect(list.current?.error).toMatch(/BACKUP_ENCRYPTION_KEY/);
    expect(list.current?.error).not.toContain('short');
  });
});

describe('missing binding', () => {
  it('skips with a warning and never starts', async () => {
    const env = makeEnv({ BACKUPS: undefined });
    const warn = vi.spyOn(console, 'warn');
    expect(await runScheduledBackup(env, db, { now: new Date('2026-12-27T04:00:00Z') })).toBeNull();
    expect(warn.mock.calls.some((c) => String(c[0]).includes('backup_skipped'))).toBe(true);
    expect(await db.prepare('SELECT 1 FROM system_settings WHERE key = ?').bind(BACKUP_STATE_KEY).first()).toBeNull();
    expect(await startBackup(env, db, { trigger: 'manual' })).toMatchObject({
      started: false,
      reason: 'NOT_CONFIGURED',
    });
    const list = await listBackups(env, db);
    expect(list).toMatchObject({ configured: false, backups: [] });
    // Weekdays: not even a warning.
    warn.mockClear();
    await runScheduledBackup(env, db, { now: new Date('2026-12-28T04:00:00Z') });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('retention', () => {
  const root = backupRoot('test');
  async function fakeBackup(id: string, complete = true) {
    await r2.put(`${root}${id}/users.0000.ndjson.gz`, 'x');
    if (complete) await r2.put(`${root}${id}/manifest.json`, '{}');
  }

  it('keeps the newest 12 complete backups and removes stale incomplete folders', async () => {
    for (let i = 1; i <= 13; i++) await fakeBackup(`2026-0${Math.ceil(i / 4)}-${String(i).padStart(2, '0')}T0400Z`);
    await fakeBackup('2026-04-01T0400Z', false); // an abandoned run
    const env = makeEnv();
    await startBackup(env, db, { trigger: 'scheduled', now: new Date('2026-12-27T04:00:00Z') });
    await runBackupToCompletion(env, db);
    const folders = [...new Set(r2.keys(root).map((k) => k.slice(root.length).split('/')[0]))].sort();
    expect(folders).toHaveLength(12);
    expect(folders.at(-1)).toBe('2026-12-27T0400Z');
    expect(folders).not.toContain('2026-01-01T0400Z');
    expect(folders).not.toContain('2026-01-02T0400Z');
    expect(folders).not.toContain('2026-04-01T0400Z');
    const audit = await db
      .prepare(`SELECT summary FROM audit_logs WHERE action = 'ops.backup'`)
      .first<{ summary: string }>();
    expect(audit?.summary).toContain('removed 3 older');
  });

  it('never deletes anything when the new backup fails, and emails founders once a day', async () => {
    for (let i = 1; i <= 13; i++) await fakeBackup(`2026-01-${String(i).padStart(2, '0')}T0400Z`);
    const before = r2.keys(root);
    r2.failPut = (key) => key.includes('2026-12-27');
    const env = makeEnv();
    await runScheduledBackup(env, db, { now: new Date('2026-12-27T04:00:00Z') });
    for (let i = 1; i <= 3; i++)
      await runScheduledBackup(env, db, { now: new Date(`2026-12-27T04:${String(i * 5).padStart(2, '0')}:00Z`) });
    expect(r2.keys(root)).toEqual(before);
    const list = await listBackups(env, db);
    expect(list.current).toMatchObject({ status: 'FAILED' });
    expect(list.current?.error).toContain('R2 put failed');
    const mails = await db
      .prepare(`SELECT recipient_email, template FROM notifications WHERE template = 'ops.backup_failed'`)
      .all<{ recipient_email: string }>();
    expect(mails.results.map((r) => r.recipient_email)).toEqual(['founder@test.com']);
    const audit = await db
      .prepare(`SELECT summary FROM audit_logs WHERE action = 'ops.backup'`)
      .first<{ summary: string }>();
    expect(audit?.summary).toContain('failed');

    // A manual retry that also fails the same day does not send a second email.
    const retryAt = new Date('2026-12-27T05:00:00Z');
    await startBackup(env, db, { trigger: 'manual', now: retryAt });
    await runBackupToCompletion(env, db, { now: retryAt });
    expect(await count(`notifications WHERE template = 'ops.backup_failed'`)).toBe(1);
  });

  it('prune with nothing old does nothing', async () => {
    await fakeBackup('2026-12-20T0400Z');
    expect(await pruneBackups(r2.asBucket(), root, '2026-12-27T0400Z')).toEqual([]);
  });
});

describe('listBackups', () => {
  it('lists newest first with sizes and row counts, plus the current run', async () => {
    const env = makeEnv({ BACKUP_ENCRYPTION_KEY: KEY });
    await startBackup(env, db, { trigger: 'scheduled', now: new Date('2026-12-20T04:00:00Z') });
    await runBackupToCompletion(env, db);
    await startBackup(env, db, { trigger: 'manual', now: new Date('2026-12-27T04:00:00Z') });
    await stepBackup(env, db, { maxFiles: 1 }); // still running
    const list = await listBackups(env, db);
    expect(list).toMatchObject({ configured: true, environment: 'test', retentionCount: 12, encryption: true });
    expect(list.backups.map((b) => [b.id, b.status])).toEqual([
      ['2026-12-27T0400Z', 'INCOMPLETE'],
      ['2026-12-20T0400Z', 'COMPLETE'],
    ]);
    const done = list.backups[1]!;
    expect(done.totalRows).toBeGreaterThan(0);
    expect(done.sizeBytes).toBeGreaterThan(0);
    expect(done.encrypted).toBe(true);
    expect(done.tables.find((t) => t.name === 'users')?.rows).toBe(3);
    expect(list.current).toMatchObject({ id: '2026-12-27T0400Z', status: 'RUNNING', trigger: 'manual' });
  });
});
