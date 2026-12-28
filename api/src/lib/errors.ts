import type { ApiErrorCode } from '../../../shared/types';

const STATUS_MAP: Record<string, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION_ERROR: 400,
  CONFLICT: 409,
  DUPLICATE_BOOKING: 409,
  SLOT_FULL: 409,
  USERNAME_REQUIRED: 409,
  CUTOFF_PASSED: 400,
  RATE_LIMITED: 429,
  BUSY_RETRY: 503,
  INTEGRATION_FAILED: 502,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly httpStatus: number = STATUS_MAP[code] ?? 500,
  ) {
    super(message);
  }
}
