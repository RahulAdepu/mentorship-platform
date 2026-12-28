import initSqlJs from 'sql.js';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import type { Env, ActorInfo } from './env';
import { requestId } from './middleware/request-id';
import { errorHandler, onError } from './middleware/error-handler';
import { authMiddleware } from './middleware/auth';
import { healthRoutes } from './routes/health';
import { authRoutes } from './routes/auth';
import { usersRoutes } from './routes/users';
import { meRoutes } from './routes/me';
import { slotsRoutes } from './routes/slots';
import { bookingsRoutes } from './routes/bookings';
import { evaluationsRoutes } from './routes/evaluations';
import { adminRoutes } from './routes/admin';
import { opsRoutes } from './routes/ops';
import { notificationsRoutes } from './routes/notifications';
import { reportsRoutes } from './routes/reports';
import { settingsRoutes } from './routes/settings';
import { accessRequestAdminRoutes, accessRequestPublicRoutes } from './routes/access-requests';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo | null } };
type SqlJsDatabase = InstanceType<Awaited<ReturnType<typeof initSqlJs>>['Database']>;
type SqlValue = number | string | Uint8Array | null;

const EMPTY_D1_META: D1Meta & Record<string, unknown> = {
  duration: 0,
  size_after: 0,
  rows_read: 0,
  rows_written: 0,
  last_row_id: 0,
  changed_db: false,
  changes: 0,
};

function wrapSqlJs(sqliteDb: SqlJsDatabase): D1Database {
  sqliteDb.run('PRAGMA foreign_keys = ON');

  function makePrepared(sql: string): D1PreparedStatement {
    let bindings: unknown[] = [];

    // Like D1, run() also returns rows: a SELECT inside db.batch() is read through run().
    // Synchronous, so batch() can run a whole batch without yielding (D1 batches are atomic).
    function runSync<T = Record<string, unknown>>(): D1Result<T> {
      const params = bindings.map((b) => (b === undefined ? null : b));
      const s = sqliteDb.prepare(sql);
      const rows: T[] = [];
      let returnsRows = false;
      try {
        s.bind(params as SqlValue[]);
        returnsRows = s.getColumnNames().length > 0;
        while (s.step()) rows.push(s.getAsObject() as T);
      } finally {
        s.free();
      }
      const changes = returnsRows ? 0 : sqliteDb.getRowsModified();
      return { results: rows, success: true, meta: { ...EMPTY_D1_META, changes, changed_db: changes > 0 } };
    }

    const stmt = {
      bind(...args: unknown[]) {
        bindings = args;
        return stmt;
      },
      async first<T = Record<string, unknown>>(col?: string): Promise<T | null> {
        // Real D1 rejects on SQL errors; do not swallow them here.
        const s = sqliteDb.prepare(sql);
        try {
          const params = bindings.map((b) => (b === undefined ? null : b));
          s.bind(params as SqlValue[]);
          if (!s.step()) return null;
          const row = s.getAsObject() as Record<string, unknown>;
          if (col) return (row[col] as T) ?? null;
          return row as T;
        } finally {
          s.free();
        }
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const rows: T[] = [];
        const s = sqliteDb.prepare(sql);
        try {
          const params = bindings.map((b) => (b === undefined ? null : b));
          s.bind(params as SqlValue[]);
          while (s.step()) {
            rows.push(s.getAsObject() as T);
          }
        } finally {
          s.free();
        }
        return { results: rows, success: true, meta: EMPTY_D1_META };
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return runSync<T>();
      },
      runSync,
      async raw<T = unknown[]>(): Promise<T[]> {
        const params = bindings.map((b) => (b === undefined ? null : b));
        const results = sqliteDb.exec(sql, params as SqlValue[]);
        if (!results.length) return [];
        return results[0]!.values as T[];
      },
    } as unknown as D1PreparedStatement;
    return stmt;
  }

  return {
    prepare(sql: string) {
      return makePrepared(sql);
    },
    async exec(sql: string) {
      sqliteDb.run(sql);
      return { count: 0, duration: 0 };
    },
    async batch(stmts: D1PreparedStatement[]) {
      // Real D1 runs a batch as a single transaction: all statements commit or none do.
      const results: D1Result[] = [];
      sqliteDb.run('BEGIN');
      try {
        for (const stmt of stmts) {
          results.push((stmt as unknown as { runSync: () => D1Result }).runSync());
        }
        sqliteDb.run('COMMIT');
      } catch (err) {
        sqliteDb.run('ROLLBACK');
        throw err;
      }
      return results;
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
}

export async function createTestDb(): Promise<{ db: D1Database; close: () => void }> {
  const SQL = await initSqlJs();
  const sqliteDb = new SQL.Database();
  const migrationsDir = fileURLToPath(new URL('../../migrations/', import.meta.url));
  for (const file of readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    sqliteDb.run(readFileSync(migrationsDir + file, 'utf-8'));
  }
  const db = wrapSqlJs(sqliteDb);
  return { db, close: () => sqliteDb.close() };
}

function createTestEnv(db: D1Database): Env {
  return {
    DB: db,
    APP_ENV: 'test',
    CORS_ORIGIN: '*',
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    SESSION_SECRET: 'test-session-secret-at-least-32-chars',
    OTP_PEPPER: 'test-otp-pepper-string',
    FOUNDER_EMAIL: 'founder@test.com',
    RESEND_API_KEY: 'test-resend-key',
  };
}

export function createTestApp(db: D1Database) {
  const app = new Hono<HonoEnv>();
  app.onError(onError);
  const env = createTestEnv(db);

  app.use('*', async (c, next) => {
    // c.env may be undefined in test; set each key explicitly
    const e = (c.env ?? {}) as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(env)) e[k] = v;
    (c as unknown as { env: unknown }).env = e;
    await next();
  });

  app.use('*', requestId());
  app.use('*', errorHandler());

  app.route('/health', healthRoutes());
  app.route('/auth/access-request', accessRequestPublicRoutes());
  app.route('/auth', authRoutes());

  app.use('/api/*', authMiddleware());
  app.route('/api/users', usersRoutes());
  app.route('/api/me', meRoutes());
  app.route('/api/slots', slotsRoutes());
  app.route('/api/bookings', bookingsRoutes());
  app.route('/api/evaluations', evaluationsRoutes());
  app.route('/api/admin', adminRoutes());
  app.route('/api/ops', opsRoutes());
  app.route('/api/notifications', notificationsRoutes());
  app.route('/api/reports', reportsRoutes());
  app.route('/api/settings', settingsRoutes());
  app.route('/api/access-requests', accessRequestAdminRoutes());

  return app;
}

const FOUNDER_ID = 'usr_founder0001';
const INTERVIEWER_ID = 'usr_intervw0001';
const CANDIDATE_ID = 'usr_candidt0001';

export const TEST_IDS = { FOUNDER_ID, INTERVIEWER_ID, CANDIDATE_ID };

export async function seedTestData(db: D1Database) {
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'ACTIVE', 'Asia/Kolkata', ?, ?)`,
    )
    .bind(FOUNDER_ID, 'founder@test.com', 'Test Founder', 'FOUNDER', now, now)
    .run();

  await db
    .prepare(
      `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'ACTIVE', 'Asia/Kolkata', ?, ?)`,
    )
    .bind(INTERVIEWER_ID, 'interviewer@test.com', 'Test Interviewer', 'INTERVIEWER', now, now)
    .run();

  // The seeded candidate has a username, so it can book (docs/USERNAMES.md).
  await db
    .prepare(
      `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, username, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'ACTIVE', 'Asia/Kolkata', 'test_candidate', ?, ?)`,
    )
    .bind(CANDIDATE_ID, 'candidate@test.com', 'Test Candidate', 'CANDIDATE', now, now)
    .run();

  const nextSaturday = getNextSaturday();
  const slotStart = new Date(nextSaturday + 'T04:30:00Z');
  const slotEnd = new Date(nextSaturday + 'T05:30:00Z');
  const deadline = new Date(slotStart.getTime() - 24 * 3600000);

  await db
    .prepare(
      `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at)
     VALUES (?, ?, ?, ?, 60, 15, 2, 0, 'INTERVIEW', 'Slot 1', 'OPEN', ?, ?, ?)`,
    )
    .bind(
      'slt_test000001',
      nextSaturday,
      slotStart.toISOString(),
      slotEnd.toISOString(),
      deadline.toISOString(),
      now,
      now,
    )
    .run();

  const slot2Start = new Date(nextSaturday + 'T06:00:00Z');
  const slot2End = new Date(nextSaturday + 'T07:00:00Z');
  const deadline2 = new Date(slot2Start.getTime() - 24 * 3600000);

  await db
    .prepare(
      `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at)
     VALUES (?, ?, ?, ?, 60, 15, 2, 0, 'INTERVIEW', 'Slot 2', 'OPEN', ?, ?, ?)`,
    )
    .bind(
      'slt_test000002',
      nextSaturday,
      slot2Start.toISOString(),
      slot2End.toISOString(),
      deadline2.toISOString(),
      now,
      now,
    )
    .run();
}

export function getNextSaturday(): string {
  // UTC throughout: mixing local getDay() with toISOString() yields a Sunday in evening time zones.
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7 || 7));
  return d.toISOString().slice(0, 10);
}

export async function insertSession(db: D1Database, userId: string, secret: string): Promise<string> {
  const { hashToken } = await import('./lib/crypto');
  const rawToken = crypto.randomUUID();
  const tokenHash = await hashToken(rawToken, secret);
  const expiresAt = new Date(Date.now() + 72 * 3600_000).toISOString();
  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(tokenHash, userId, expiresAt)
    .run();
  return rawToken;
}

export function authedRequest(path: string, token: string, opts: RequestInit = {}): Request {
  const headers = new Headers(opts.headers);
  headers.set('Cookie', `session=${token}`);
  if (!headers.has('Origin')) headers.set('Origin', 'http://localhost');
  if (opts.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return new Request(`http://localhost${path}`, { ...opts, headers });
}

/**
 * Turns automatic interviewer assignment off (it is on by default), for tests about manual
 * assignment that need a new booking to start with no interviewer. See api/src/services/auto-assign.ts.
 */
export async function disableAutoAssign(db: D1Database): Promise<void> {
  await db
    .prepare(
      `INSERT OR REPLACE INTO system_settings (key, value, updated_by) VALUES ('autoAssignInterviewers', 'false', 'test')`,
    )
    .run();
}
