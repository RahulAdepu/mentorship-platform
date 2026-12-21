import type { Context } from 'hono';

export function ok<T>(c: Context, data: T, status: 200 | 201 = 200) {
  return c.json({ ok: true, requestId: c.get('requestId'), data }, status);
}

/** A list page: `data` stays the array; `nextCursor` is null on the last page (lib/pagination.ts). */
export function okPage<T>(c: Context, page: { items: T[]; nextCursor: string | null }) {
  return c.json({ ok: true, requestId: c.get('requestId'), data: page.items, nextCursor: page.nextCursor });
}
