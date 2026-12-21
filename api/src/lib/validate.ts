const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Anything that is not a string (a number or object from a JSON body) normalizes to ''. */
export function normalizeEmail(email: unknown): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function isValidEmail(email: unknown): boolean {
  const norm = normalizeEmail(email);
  return norm.length >= 5 && norm.length <= 254 && EMAIL_RE.test(norm);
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
