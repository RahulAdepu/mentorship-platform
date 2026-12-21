/**
 * Optional keyset pagination for list endpoints (docs/API_CONTRACT.md, docs/PERFORMANCE.md).
 *
 *   ?limit=N      page size, 1..MAX_PAGE_SIZE (default: the endpoint's cap, large enough that the
 *                 current frontend, which never sends a limit, still gets every row it needs)
 *   ?cursor=...   opaque value from the previous page's `nextCursor`
 *
 * The response keeps its shape (`data` is still the array); the envelope gains `nextCursor`,
 * null on the last page. Cursors are keyset positions (the sort key of the last row), so a page
 * is an index range scan and rows added meanwhile never shift later pages.
 */
import type { Context } from 'hono';
import { and, eq, gt, lt, or, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { AppError } from './errors';

export const DEFAULT_PAGE_SIZE = 500;
export const MAX_PAGE_SIZE = 1000;

type Key = string | number;

export interface PageRequest {
  limit: number;
  /** Sort key of the last row of the previous page, or null for the first page. */
  after: Key[] | null;
}

export interface SortKey {
  column: SQLiteColumn;
  dir: 'asc' | 'desc';
}

function encode(values: Key[]): string {
  return btoa(JSON.stringify(values)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(cursor: string, size: number): Key[] {
  try {
    const json = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'));
    const values = JSON.parse(json) as unknown;
    if (
      Array.isArray(values) &&
      values.length === size &&
      values.every((v) => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)))
    ) {
      return values as Key[];
    }
  } catch {
    /* fall through */
  }
  throw new AppError('VALIDATION_ERROR', 'Invalid cursor. Start again from the first page.');
}

/** Reads ?limit and ?cursor; rejects malformed values with 400. */
export function readPage(c: Context, keys: SortKey[], defaultLimit = DEFAULT_PAGE_SIZE): PageRequest {
  const rawLimit = c.req.query('limit');
  let limit = defaultLimit;
  if (rawLimit !== undefined && rawLimit !== '') {
    limit = Number(rawLimit);
    if (!/^\d+$/.test(rawLimit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      throw new AppError('VALIDATION_ERROR', `limit must be a whole number from 1 to ${MAX_PAGE_SIZE}.`);
    }
  }
  const cursor = c.req.query('cursor');
  return { limit, after: cursor ? decode(cursor, keys.length) : null };
}

/** WHERE condition for "rows after this position" in the given sort order (null on page one). */
export function afterCondition(keys: SortKey[], after: Key[] | null): SQL | undefined {
  if (!after) return undefined;
  const branches: SQL[] = [];
  for (let i = 0; i < keys.length; i++) {
    const equalPrefix = keys.slice(0, i).map((k, j) => eq(k.column, after[j]));
    const k = keys[i]!;
    const beyond = k.dir === 'asc' ? gt(k.column, after[i]) : lt(k.column, after[i]);
    branches.push(equalPrefix.length ? and(...equalPrefix, beyond)! : beyond);
  }
  return or(...branches);
}

/**
 * Trims a result fetched with `limit + 1` rows to one page and computes the next cursor.
 * `keyOf` returns the row's values for the sort keys, in order.
 */
export function toPage<T>(rows: T[], page: PageRequest, keyOf: (row: T) => Key[]) {
  const hasMore = rows.length > page.limit;
  const items = hasMore ? rows.slice(0, page.limit) : rows;
  const last = items[items.length - 1];
  return { items, nextCursor: hasMore && last !== undefined ? encode(keyOf(last)) : null };
}
