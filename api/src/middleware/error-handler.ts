import type { ErrorHandler as HonoErrorHandler, MiddlewareHandler } from 'hono';
import { AppError } from '../lib/errors';

export const onError: HonoErrorHandler = (err, c) => {
  const requestId = c.get('requestId') ?? 'unknown';
  if (err instanceof AppError) {
    return c.json({ ok: false, requestId, error: { code: err.code, message: err.message } }, err.httpStatus as 400);
  }
  if ('code' in err && 'httpStatus' in err) {
    const ae = err as Error & { code: string; httpStatus: number };
    return c.json({ ok: false, requestId, error: { code: ae.code, message: ae.message } }, ae.httpStatus as 400);
  }
  if (/SLOT_FULL/.test(err.message) || /SLOT_FULL/.test(String((err as { cause?: unknown }).cause ?? ''))) {
    return c.json({ ok: false, requestId, error: { code: 'SLOT_FULL' as const, message: 'This slot is unavailable for booking.' } }, 409);
  }
  console.error(`[${requestId}] Unhandled error:`, err);
  return c.json(
    { ok: false, requestId, error: { code: 'INTERNAL_ERROR' as const, message: 'An unexpected error occurred.' } },
    500,
  );
};

export function errorHandler(): MiddlewareHandler {
  return async (c, next) => {
    try {
      await next();
    } catch (err: unknown) {
      if (err instanceof Error) throw err;
      throw new Error(String(err));
    }
  };
}
