import type { Context } from 'hono';
import { AppError } from './errors';

/**
 * Read the request body as a JSON object.
 *
 * Handlers read fields straight off the body, so `null`, arrays and scalars must be refused
 * here: `body.email` on a `null` body threw a TypeError and surfaced as a 500.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fields are validated one by one by each handler
export async function readJsonObject(c: Context): Promise<Record<string, any>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new AppError('VALIDATION_ERROR', 'Request body is malformed.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('VALIDATION_ERROR', 'Send the request fields as a JSON object.');
  }
  return body as Record<string, unknown>;
}
