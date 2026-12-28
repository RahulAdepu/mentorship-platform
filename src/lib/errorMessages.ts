import type { ApiErrorCode } from '@/services/contract';

/**
 * Friendly, user-facing wording for every API error code. Codes whose server message is already
 * specific and written for people (validation, conflicts, slot rules) keep that message; the rest
 * always use the wording here so a raw code, status number or stack text never reaches the screen.
 */
const FRIENDLY: Record<ApiErrorCode, { message: string; preferServerMessage: boolean }> = {
  UNAUTHORIZED: { message: 'Your session has ended. Please sign in again.', preferServerMessage: true },
  FORBIDDEN: { message: 'You do not have permission to do that.', preferServerMessage: true },
  NOT_FOUND: { message: 'We could not find that. It may have been removed.', preferServerMessage: true },
  VALIDATION_ERROR: { message: 'Some details are not valid. Please check and try again.', preferServerMessage: true },
  CONFLICT: { message: 'That clashes with a recent change. Refresh and try again.', preferServerMessage: true },
  DUPLICATE_BOOKING: { message: 'You already have a booking for this.', preferServerMessage: true },
  SLOT_FULL: { message: 'That slot has just filled up. Please pick another one.', preferServerMessage: true },
  USERNAME_REQUIRED: { message: 'Choose a username before booking.', preferServerMessage: true },
  CUTOFF_PASSED: { message: 'It is too late to change this booking.', preferServerMessage: true },
  RATE_LIMITED: { message: 'Too many attempts. Please wait a minute and try again.', preferServerMessage: true },
  BUSY_RETRY: { message: 'The server is busy. Please try again in a moment.', preferServerMessage: false },
  INTEGRATION_FAILED: {
    message: 'We could not reach the server. Check your connection and try again.',
    preferServerMessage: true,
  },
  INTERNAL_ERROR: { message: 'Something went wrong on our side. Please try again.', preferServerMessage: false },
};

const FALLBACK = 'Something went wrong. Please try again.';

/** A message that is just a code or looks machine-generated is never shown as-is. */
function isHumanMessage(message: string): boolean {
  const text = message.trim();
  if (text.length < 4) return false;
  if (/^[A-Z][A-Z0-9_]+$/.test(text)) return false; // e.g. "SLOT_FULL"
  if (/\[object Object\]|^undefined$|^null$/i.test(text)) return false;
  if (/^(Type|Reference|Syntax)Error\b|^Failed to fetch$|NetworkError/i.test(text)) return false;
  return true;
}

function isKnownCode(code: unknown): code is ApiErrorCode {
  return typeof code === 'string' && code in FRIENDLY;
}

/** The text to show a person for an API error code and (optional) server message. */
export function friendlyMessage(code: string | undefined, serverMessage?: string): string {
  const human = serverMessage && isHumanMessage(serverMessage) ? serverMessage.trim() : null;
  if (isKnownCode(code)) {
    const entry = FRIENDLY[code];
    return entry.preferServerMessage && human ? human : entry.message;
  }
  return human ?? FALLBACK;
}

/** Friendly text for anything thrown: an ApiError (has `code`), a plain Error, or something else. */
export function getErrorMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const { code, message } = error as { code?: unknown; message?: unknown };
    return friendlyMessage(typeof code === 'string' ? code : undefined, typeof message === 'string' ? message : '');
  }
  if (typeof error === 'string') return friendlyMessage(undefined, error);
  return FALLBACK;
}

/** Codes where retrying the same request cannot succeed, so a query should fail fast. */
export function isPermanentError(error: unknown): boolean {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  return (
    code === 'UNAUTHORIZED' ||
    code === 'FORBIDDEN' ||
    code === 'NOT_FOUND' ||
    code === 'VALIDATION_ERROR' ||
    code === 'RATE_LIMITED'
  );
}
