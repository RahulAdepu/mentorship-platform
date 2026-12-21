import type { ErrorHandler as HonoErrorHandler, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { AppError } from '../lib/errors';

export const onError: HonoErrorHandler = (err, c) => {
  const requestId = c.get('requestId') ?? 'unknown';
  if (err instanceof AppError) {
    return c.json({ ok: false, requestId, error: { code: err.code, message: err.message } }, err.httpStatus as 400);
  }
  // Unparseable request bodies are the client's fault: c.req.json() throws a
  // raw SyntaxError, and Hono's body helpers/validators throw HTTPException(400).
  if (err instanceof SyntaxError || (err instanceof HTTPException && err.status === 400)) {
    return c.json(
      { ok: false, requestId, error: { code: 'VALIDATION_ERROR' as const, message: 'Request body is malformed.' } },
      400,
    );
  }
  if (err instanceof HTTPException) {
    return err.getResponse();
  }
  if ('code' in err && 'httpStatus' in err) {
    const ae = err as Error & { code: string; httpStatus: number };
    return c.json({ ok: false, requestId, error: { code: ae.code, message: ae.message } }, ae.httpStatus as 400);
  }
  const dbMessage = `${err.message} ${String((err as { cause?: unknown }).cause ?? '')}`;
  if (/SLOT_FULL/.test(dbMessage)) {
    return c.json(
      { ok: false, requestId, error: { code: 'SLOT_FULL' as const, message: 'This slot is unavailable for booking.' } },
      409,
    );
  }
  if (/DUPLICATE_BOOKING|UNIQUE constraint failed: bookings\.slot_id/.test(dbMessage)) {
    return c.json(
      {
        ok: false,
        requestId,
        error: { code: 'DUPLICATE_BOOKING' as const, message: 'You already have an active booking.' },
      },
      409,
    );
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
