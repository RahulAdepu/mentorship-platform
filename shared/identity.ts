// Identity field rules shared by the Worker API (authoritative) and the web app (instant feedback):
// person names, email addresses, phone numbers and the bulk-invite paste format.
// Why each rule exists, with sources: docs/USER_VALIDATION.md.
import { z } from 'zod';
import type { Role } from './types';

export const ROLES: readonly Role[] = ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'];

export const NAME_MAX = 100;
export const EMAIL_MAX = 254;
export const EMAIL_LOCAL_MAX = 64;
export const PHONE_INPUT_MAX = 30;
export const PHONE_MIN_DIGITS = 7;
export const PHONE_MAX_DIGITS = 15;
export const BULK_INVITE_MAX = 200;

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

/** Whitespace a paste can carry (tab, newline, NBSP, ideographic space...). U+FEFF is NOT here: it is invisible. */
const WHITESPACE = /[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g;
const JOINERS = new Set(['\u200C', '\u200D']); // ZWNJ / ZWJ
const NAME_PUNCTUATION = new Set(["'", '\u2019', '-', '\u2010', '.', ',', '\u00B7', '\u30FB']);
const EDGE_PUNCTUATION = new Set(['-', '\u2010', '.', ',', '\u00B7', '\u30FB']);
const LETTER = /\p{L}/u;
const LETTER_OR_MARK = /[\p{L}\p{M}]/u;
const LATIN = /\p{Script=Latin}/u;
const NAME_CHAR = /[\p{L}\p{M}\p{Nd} ]/u;
const FORMAT_CHAR = /\p{Cf}/u;
const CONTROL_CHAR = /\p{Cc}/u;

/** How a character is shown in an error message: printable as itself, invisible ones by code point. */
function describeChar(ch: string): string {
  if (FORMAT_CHAR.test(ch) || CONTROL_CHAR.test(ch)) {
    return `an invisible character (U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})`;
  }
  return `"${ch}"`;
}

/**
 * ZWNJ/ZWJ are spelling in Persian, Arabic and Indic names (e.g. Persian "مهرنوش‌"), so they are kept
 * there: only between two letters/marks and not after a Latin letter, where they only hide text.
 */
function isAllowedJoiner(chars: string[], i: number): boolean {
  const prev = chars[i - 1];
  const next = chars[i + 1];
  return !!prev && !!next && LETTER_OR_MARK.test(prev) && LETTER_OR_MARK.test(next) && !LATIN.test(prev);
}

/**
 * Validates and normalises a person's name (one full-name field: given + family name, a mononym,
 * any script). Returns the NFC form with whitespace trimmed and collapsed.
 */
export function validatePersonName(raw: unknown, label = 'Name'): Checked<string> {
  if (typeof raw !== 'string') return fail(`${label} must be text.`);
  const value = raw.normalize('NFC').replace(WHITESPACE, ' ').trim();
  if (!value) return fail(`${label} is required.`);

  const chars = Array.from(value);
  if (chars.length > NAME_MAX) return fail(`${label} must be at most ${NAME_MAX} characters.`);

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (JOINERS.has(ch) && isAllowedJoiner(chars, i)) continue;
    if (FORMAT_CHAR.test(ch) || CONTROL_CHAR.test(ch)) {
      return fail(`${label} contains ${describeChar(ch)}. Type it again instead of pasting formatted text.`);
    }
    if (!NAME_CHAR.test(ch) && !NAME_PUNCTUATION.has(ch)) {
      return fail(`${label} can't contain ${describeChar(ch)}. Use letters, spaces, apostrophes, hyphens and periods.`);
    }
  }
  if (!LETTER.test(value)) return fail(`${label} must include letters.`);
  if (EDGE_PUNCTUATION.has(chars[0]!) || (EDGE_PUNCTUATION.has(chars.at(-1)!) && chars.at(-1) !== '.')) {
    return fail(`${label} can't start or end with punctuation.`);
  }
  if (/([-'\u2019.,\u2010])\1/u.test(value)) return fail(`${label} can't repeat punctuation like "--" or "..".`);
  return { ok: true, value };
}

/**
 * For names that come from somewhere we don't control (a Google profile, an email's local part):
 * the valid form if there is one, otherwise the text with disallowed characters removed, otherwise
 * `fallback`. Never throws.
 */
export function coercePersonName(raw: unknown, fallback: string): string {
  const direct = validatePersonName(raw);
  if (direct.ok) return direct.value;
  if (typeof raw !== 'string') return fallback;
  const cleaned = Array.from(raw.normalize('NFC').replace(WHITESPACE, ' '))
    .filter((ch) => NAME_CHAR.test(ch) || NAME_PUNCTUATION.has(ch))
    .join('')
    .replace(/([-'\u2019.,\u2010])\1+/gu, '$1')
    .replace(/^[-\u2010.,\u00B7\u30FB\s]+|[-\u2010,\u00B7\u30FB\s]+$/gu, '')
    .replace(/ {2,}/g, ' ')
    .slice(0, NAME_MAX)
    .trim();
  const again = validatePersonName(cleaned);
  return again.ok ? again.value : fallback;
}

// ---------------------------------------------------------------------------------------------
// Email

/** RFC 5322 dot-atom "atext" (ASCII only: internationalised local parts, RFC 6531, are not accepted). */
const LOCAL_PART = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const ASCII = /^[\x20-\x7E]*$/;

/** Unicode domain -> punycode (IDNA/UTS #46 via the WHATWG URL parser); null if it is not a valid host. */
function domainToAscii(domain: string): string | null {
  if (ASCII.test(domain)) return domain;
  if (/[/?#@:\\[\]%\s]/.test(domain)) return null;
  try {
    const host = new URL(`http://${domain}/`).hostname;
    return ASCII.test(host) ? host : null;
  } catch {
    return null;
  }
}

/**
 * Validates and canonicalises an email address: trimmed, NFC, lower-cased, Unicode domain converted
 * to punycode. Plus-addressing and subdomains are kept as typed; Gmail dots are NOT removed.
 */
export function validateEmailAddress(raw: unknown): Checked<string> {
  if (typeof raw !== 'string') return fail('Email must be text.');
  const value = raw.normalize('NFC').trim().toLowerCase();
  if (!value) return fail('Email is required.');
  if (new RegExp(WHITESPACE.source).test(value)) return fail("Email can't contain spaces.");
  for (const ch of value) {
    if (FORMAT_CHAR.test(ch) || CONTROL_CHAR.test(ch)) return fail(`Email contains ${describeChar(ch)}.`);
  }
  const at = value.split('@');
  if (at.length !== 2) return fail('Email must contain exactly one @, like name@example.com.');
  const [local, rawDomain] = at as [string, string];
  if (!local) return fail('Enter the part before the @.');
  if (!rawDomain) return fail('Enter the domain after the @, like example.com.');
  if (local.length > EMAIL_LOCAL_MAX)
    return fail(`The part before the @ must be at most ${EMAIL_LOCAL_MAX} characters.`);
  if (!ASCII.test(local)) return fail('Use only English letters, digits and . _ + - before the @.');
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return fail("Before the @, an email can't start or end with a dot or have two dots in a row.");
  }
  if (!LOCAL_PART.test(local)) return fail('The part before the @ contains a character email addresses cannot use.');

  const domain = domainToAscii(rawDomain);
  if (!domain) return fail('The domain after the @ is not valid.');
  const labels = domain.split('.');
  if (labels.length < 2) return fail('Email domain needs an ending like .com or .in.');
  if (labels.some((l) => !DOMAIN_LABEL.test(l))) return fail('The domain after the @ is not valid.');
  if (!TLD.test(labels.at(-1)!)) return fail('Email domain needs an ending like .com or .in.');

  const canonical = `${local}@${domain}`;
  if (canonical.length > EMAIL_MAX) return fail(`Email must be at most ${EMAIL_MAX} characters.`);
  return { ok: true, value: canonical };
}

/** The comparison/storage key for an email; for invalid input the trimmed, lower-cased text (never throws). */
export function canonicalEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const r = validateEmailAddress(raw);
  return r.ok ? r.value : raw.normalize('NFC').trim().toLowerCase();
}

// ---------------------------------------------------------------------------------------------
// Phone

/**
 * Validates an international phone number (ITU-T E.164: "+", country code, at most 15 digits).
 * Spaces, dashes, dots, slashes and brackets are accepted for readability and dropped; "00" is read
 * as "+". Returns "+digits", or null for an empty value.
 */
export function validatePhone(raw: unknown): Checked<string | null> {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return fail('Phone must be text.');
  const value = raw.normalize('NFKC').trim(); // NFKC: full-width digits (０-９) become 0-9
  if (!value) return { ok: true, value: null };
  if (value.length > PHONE_INPUT_MAX) return fail(`Phone must be at most ${PHONE_INPUT_MAX} characters.`);
  if (!/^\+?[0-9 ().\-/]+$/.test(value)) return fail('Phone may only contain digits, spaces, +, -, ( and ).');
  let digits = value.replace(/\D/g, '');
  const international = value.startsWith('+') || digits.startsWith('00');
  if (!value.startsWith('+') && digits.startsWith('00')) digits = digits.slice(2);
  if (!international) return fail('Include the country code, starting with +, e.g. +91 98765 43210.');
  if (digits.startsWith('0')) return fail('A country code never starts with 0.');
  if (digits.length < PHONE_MIN_DIGITS || digits.length > PHONE_MAX_DIGITS) {
    return fail(`Phone must have ${PHONE_MIN_DIGITS} to ${PHONE_MAX_DIGITS} digits including the country code.`);
  }
  return { ok: true, value: `+${digits}` };
}

/** Readable form of a stored "+digits" number (India and NANP grouped); anything else as stored. */
export function formatPhone(stored: string | null | undefined): string {
  if (!stored) return '';
  const india = /^\+91(\d{5})(\d{5})$/.exec(stored);
  if (india) return `+91 ${india[1]} ${india[2]}`;
  const nanp = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(stored);
  if (nanp) return `+1 ${nanp[1]} ${nanp[2]} ${nanp[3]}`;
  return stored;
}

// ---------------------------------------------------------------------------------------------
// zod schemas (same rules on both sides)

const fromChecked =
  <T>(check: (raw: unknown) => Checked<T>) =>
  (v: unknown, ctx: z.RefinementCtx): T => {
    const r = check(v);
    if (!r.ok) {
      ctx.addIssue({ code: 'custom', message: r.message });
      return z.NEVER;
    }
    return r.value;
  };

export const personNameSchema = z.unknown().transform(fromChecked((v) => validatePersonName(v, 'Full name')));
export const emailSchema = z.unknown().transform(fromChecked(validateEmailAddress));
export const phoneSchema = z.unknown().transform(fromChecked(validatePhone));

export const inviteUserSchema = z.object({
  email: emailSchema,
  fullName: personNameSchema,
  role: z.enum(ROLES as [Role, ...Role[]], { error: 'Choose a role.' }),
});

// ---------------------------------------------------------------------------------------------
// Bulk invite paste

export interface BulkInviteLine {
  /** 1-based line number in the pasted text. */
  line: number;
  raw: string;
  fullName: string;
  email: string;
  /** Why the line cannot be invited; absent when it is valid. */
  error?: string;
}

/** Splits one CSV/TSV line, honouring "double quoted, fields". */
function splitDelimited(line: string): string[] {
  const delimiter = line.includes('\t') ? '\t' : ',';
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"' && !cur.trim()) quoted = true;
    else if (ch === delimiter) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((f) => f.trim());
}

/** Reads "Name <email>", "Name, email", "email, Name" or tab-separated lines. */
function readInviteLine(raw: string): { fullName: string; email: string } {
  const angle = /^(.*?)<([^<>]*)>\s*,?\s*$/.exec(raw);
  if (angle)
    return {
      fullName: angle[1]!
        .trim()
        .replace(/^"(.*)"$/, '$1')
        .replace(/,$/, '')
        .trim(),
      email: angle[2]!.trim(),
    };
  const fields = splitDelimited(raw).filter((f) => f !== '');
  const emailIndex = fields.findIndex((f) => f.includes('@'));
  if (emailIndex < 0) return { fullName: fields.join(' '), email: '' };
  const email = fields[emailIndex]!;
  const fullName = fields.filter((_, i) => i !== emailIndex).join(' ');
  return { fullName, email };
}

/**
 * Parses pasted invite lines (blank lines and a "name,email" header are skipped). Every line is
 * validated with the same rules as a single invite; repeated addresses within the paste are flagged.
 */
export function parseBulkInvite(text: string): BulkInviteLine[] {
  const out: BulkInviteLine[] = [];
  const seen = new Map<string, number>();
  text.split(/\r\n|\r|\n/).forEach((rawLine, i) => {
    const raw = rawLine.trim();
    if (!raw) return;
    if (/^"?(full\s*)?name"?\s*[,\t]\s*"?e-?mail"?$|^"?e-?mail"?\s*[,\t]\s*"?(full\s*)?name"?$/i.test(raw)) return;
    const line = i + 1;
    const parsed = readInviteLine(raw);
    const entry: BulkInviteLine = { line, raw, fullName: parsed.fullName, email: parsed.email };
    if (out.length >= BULK_INVITE_MAX) {
      out.push({ ...entry, error: `Only ${BULK_INVITE_MAX} invites at a time.` });
      return;
    }
    if (!parsed.email) {
      out.push({ ...entry, error: 'No email address. Use "Name <email>" or "Name, email".' });
      return;
    }
    const email = validateEmailAddress(parsed.email);
    if (!email.ok) {
      out.push({ ...entry, error: email.message });
      return;
    }
    entry.email = email.value;
    const name = validatePersonName(parsed.fullName, 'Name');
    if (!name.ok) {
      out.push({ ...entry, error: parsed.fullName ? name.message : 'No name. Use "Name <email>".' });
      return;
    }
    entry.fullName = name.value;
    const dup = seen.get(email.value);
    if (dup !== undefined) {
      out.push({ ...entry, error: `Same email as line ${dup}.` });
      return;
    }
    seen.set(email.value, line);
    out.push(entry);
  });
  return out;
}
