/**
 * Development/test-only D1 instrumentation, used by api-e2e/perf/measure.mjs (docs/PERFORMANCE.md).
 *
 * When the Worker runs with DB_STATS=1 and APP_ENV is development or test, a request sent with
 * the header `x-db-stats: 1` gets its D1 binding wrapped, and the response carries
 *   x-db-queries      statements sent to D1 (a batch counts each statement; exec counts 1)
 *   x-db-round-trips  calls to D1 (a batch is one round trip)
 *   x-db-rows-read    sum of meta.rows_read
 *   x-db-rows-written sum of meta.rows_written
 * and the cron run logs the same numbers as {"event":"db_stats",...}.
 *
 * Drizzle reads through D1's raw(), which returns no meta. In stats mode a SELECT sent through
 * raw() is therefore executed a second time with all() just to read its meta; stats runs are for
 * counting, so latency must be measured in separate runs without DB_STATS.
 *
 * Production never wraps anything: isDbStatsEnabled() is false unless both conditions hold, and
 * DB_STATS is never set in wrangler.toml.
 */
import type { Env } from '../env';

export interface DbStats {
  queries: number;
  roundTrips: number;
  rowsRead: number;
  rowsWritten: number;
}

const STATS_ENVS = new Set(['development', 'test']);

/** Unwraps an instrumented binding (so per-isolate caches can key on the real binding). */
export const RAW_DB = Symbol('rawDb');

export function isDbStatsEnabled(env: Pick<Env, 'APP_ENV'> & { DB_STATS?: string }): boolean {
  return env.DB_STATS === '1' && STATS_ENVS.has(env.APP_ENV);
}

export function rawBinding(db: D1Database): D1Database {
  return ((db as unknown as Record<symbol, D1Database | undefined>)[RAW_DB] ?? db) as D1Database;
}

function addMeta(stats: DbStats, meta: Partial<D1Meta> | undefined) {
  stats.rowsRead += Number(meta?.rows_read ?? 0);
  stats.rowsWritten += Number(meta?.rows_written ?? 0);
}

const isSelect = (sql: string) => /^\s*(select|with)\b/i.test(sql);

export function instrumentD1(db: D1Database): { db: D1Database; stats: DbStats } {
  const stats: DbStats = { queries: 0, roundTrips: 0, rowsRead: 0, rowsWritten: 0 };
  const wrapped = new WeakMap<object, D1PreparedStatement>();

  function wrapStmt(inner: D1PreparedStatement, sql: string): D1PreparedStatement {
    const stmt: D1PreparedStatement = Object.create(inner);
    wrapped.set(stmt, inner);
    stmt.bind = (...values: unknown[]) => wrapStmt(inner.bind(...values), sql);
    stmt.first = (async (col?: string) => {
      stats.queries++;
      stats.roundTrips++;
      const res = await inner.all();
      addMeta(stats, res.meta);
      const row = (res.results[0] ?? null) as Record<string, unknown> | null;
      return col ? (row?.[col] ?? null) : row;
    }) as D1PreparedStatement['first'];
    stmt.all = (async () => {
      stats.queries++;
      stats.roundTrips++;
      const res = await inner.all();
      addMeta(stats, res.meta);
      return res;
    }) as D1PreparedStatement['all'];
    stmt.run = (async () => {
      stats.queries++;
      stats.roundTrips++;
      const res = await inner.run();
      addMeta(stats, res.meta);
      return res;
    }) as D1PreparedStatement['run'];
    stmt.raw = (async (opts?: { columnNames?: boolean }) => {
      stats.queries++;
      stats.roundTrips++;
      const rows = await inner.raw(opts as { columnNames: true });
      // raw() has no meta: re-run read-only statements once to learn rows_read (see header).
      if (isSelect(sql)) addMeta(stats, (await inner.all()).meta);
      return rows;
    }) as D1PreparedStatement['raw'];
    return stmt;
  }

  const proxy = Object.create(db) as D1Database;
  Object.assign(proxy, {
    [RAW_DB]: rawBinding(db),
    prepare: (sql: string) => wrapStmt(db.prepare(sql), sql),
    batch: async (stmts: D1PreparedStatement[]) => {
      stats.queries += stmts.length;
      stats.roundTrips++;
      const res = await db.batch(stmts.map((s) => wrapped.get(s) ?? s));
      for (const r of res) addMeta(stats, r.meta);
      return res;
    },
    exec: async (sql: string) => {
      stats.queries++;
      stats.roundTrips++;
      return db.exec(sql);
    },
  });
  return { db: proxy, stats };
}

export function statsHeaders(stats: DbStats): Record<string, string> {
  return {
    'x-db-queries': String(stats.queries),
    'x-db-round-trips': String(stats.roundTrips),
    'x-db-rows-read': String(stats.rowsRead),
    'x-db-rows-written': String(stats.rowsWritten),
  };
}
