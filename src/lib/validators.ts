import { canonicalEmail, validateEmailAddress } from '../../shared/identity';

const OTP_PATTERN = /^\d{6}$/;

/** Same canonical form as the API: trimmed, NFC, lower-cased, Unicode domain as punycode. */
export function normalizeEmail(email: string): string {
  return canonicalEmail(email);
}

/** Same rules as the API (shared/identity.ts); see docs/USER_VALIDATION.md. */
export function isValidEmail(email: string): boolean {
  return validateEmailAddress(email).ok;
}

export function isValidOtp(code: string): boolean {
  return OTP_PATTERN.test(code.trim());
}

/**
 * Only allows safe http/https URLs to prevent javascript: or data: injection.
 */
export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}
