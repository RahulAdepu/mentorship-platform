import { canonicalEmail, validateEmailAddress } from '../../../shared/identity';

/**
 * The storage/comparison form of an email: trimmed, NFC, lower-cased, Unicode domain as punycode
 * (shared/identity.ts). Anything that is not a string (a number or object from a JSON body) is ''.
 */
export function normalizeEmail(email: unknown): string {
  return canonicalEmail(email);
}

/** Same rules as the web app (shared/identity.ts validateEmailAddress); see docs/USER_VALIDATION.md. */
export function isValidEmail(email: unknown): boolean {
  return validateEmailAddress(email).ok;
}

export function sanitize(value: string | undefined | null, maxLen = 500): string {
  // eslint-disable-next-line no-control-regex -- stripping ASCII control characters is the point
  const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
  const str = String(value ?? '')
    .replace(CONTROL_CHARS, '')
    .trim();
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}

export function isSafeUrl(raw: string): boolean {
  return /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(raw.trim());
}
