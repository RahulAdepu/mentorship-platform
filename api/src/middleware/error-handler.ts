import type { MiddlewareHandler } from 'hono';
import { AppError } from '../lib/errors';

export function errorHandler(): MiddlewareHandler {
  return async (c, next) => {
    try {
      await next();
    } catch (err) {
      const requestId = c.get('requestId') ?? 'unknown';
      if (err instanceof AppError) {
        return c.json({ ok: false, requestId, error: { code: err.code, message: err.message } }, err.httpStatus as 400);
      }
      console.error(`[${requestId}] Unhandled error:`, err);
      return c.json(
        { ok: false, requestId, error: { code: 'INTERNAL_ERROR' as const, message: 'An unexpected error occurred.' } },
        500,
      );
    }
  };
}
