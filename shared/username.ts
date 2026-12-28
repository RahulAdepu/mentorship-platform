/**
 * Candidate usernames (docs/USERNAMES.md): the one name other candidates see, shown as `@tony_dev`.
 * The Worker (api/src/routes/me.ts) and the local adapter both use these rules and messages.
 */

/** Short, like most platforms (X/Twitter allows 15). Names already held that are longer stay valid. */
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 15;

export const USERNAME_RULES_TEXT = '3–15 characters: letters, digits and _, starting with a letter.';

export const BRAND_NAME_MESSAGE = "A brand name on its own can't be a username. Add your own touch, like k8s_ram.";

export const USERNAME_TAKEN_MESSAGE = 'That username is taken.';
export const USERNAME_REQUIRED_MESSAGE = 'Choose a username before booking.';

/** How often a username may change; setting it the first time does not count. */
export const USERNAME_CHANGE_DAYS = 30;

const RESERVED = new Set([
  'admin',
  'administrator',
  'support',
  'staff',
  'founder',
  'cofounder',
  'co_founder',
  'interviewer',
  'mentor',
  'system',
  'root',
  'null',
  'undefined',
  'me',
  'you',
  'anonymous',
  'another_candidate',
]);

/**
 * Tool and company names that may be part of a username (k8s_ram, github_ram) but not the whole of it, so no one
 * looks like an official account. Compared after removing underscores and trailing digits (git_hub, docker42).
 */
const BRANDS = new Set([
  'github',
  'gitlab',
  'bitbucket',
  'kubernetes',
  'k8s',
  'docker',
  'terraform',
  'hashicorp',
  'helm',
  'ansible',
  'jenkins',
  'argocd',
  'prometheus',
  'grafana',
  'datadog',
  'openshift',
  'redhat',
  'linux',
  'aws',
  'amazon',
  'azure',
  'microsoft',
  'gcp',
  'google',
  'cloudflare',
  'vercel',
  'oracle',
  'ibm',
]);

/** True when the name is only a brand, ignoring case, underscores and trailing digits. */
export function isBareBrandName(u: string): boolean {
  const core = normalizeUsername(u).toLowerCase().replace(/_/g, '').replace(/\d+$/, '');
  return BRANDS.has(core);
}

export function normalizeUsername(raw: string): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Reserved names, case-insensitively, plus anything starting with "admin" or "support". */
export function isReservedUsername(u: string): boolean {
  const lower = normalizeUsername(u).toLowerCase();
  return RESERVED.has(lower) || lower.startsWith('admin') || lower.startsWith('support');
}

/**
 * null when the username is acceptable, otherwise the message to show. A `current` name that has since
 * become reserved may be saved again, in any casing.
 */
export function validateUsername(raw: string, current?: string | null): string | null {
  const u = normalizeUsername(raw);
  if (!u) return 'Choose a username.';
  // The name already held (any casing) is grandfathered: a later, stricter rule never locks someone out of it.
  const keepsName = u.toLowerCase() === current?.toLowerCase();
  if (u.length < USERNAME_MIN_LENGTH || (u.length > USERNAME_MAX_LENGTH && !keepsName)) {
    return 'Usernames are 3–15 characters.';
  }
  if (!/^[A-Za-z]/.test(u)) return 'Usernames must start with a letter.';
  if (!/^[A-Za-z0-9_]+$/.test(u)) return 'Usernames can use only letters, digits and _.';
  if (!keepsName && isReservedUsername(u)) return 'That username is reserved. Choose another.';
  if (!keepsName && isBareBrandName(u)) return BRAND_NAME_MESSAGE;
  return null;
}

/** `@tony_dev`, or `Booked` for a holder who has not chosen a username yet. */
export function formatHandle(u: string | null | undefined): string {
  return u ? `@${u}` : 'Booked';
}

/** When the username may change again: 30 days after the last change, or null when it may change now. */
export function usernameChangeableAt(changedAt: string | null | undefined, now: Date = new Date()): string | null {
  if (!changedAt) return null;
  const at = new Date(Date.parse(changedAt) + USERNAME_CHANGE_DAYS * 86_400_000);
  if (Number.isNaN(at.getTime()) || at.getTime() <= now.getTime()) return null;
  return at.toISOString();
}

const IST_DATE = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Kolkata',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

/** The refusal for a change inside the 30 days, dated in IST ("Jan 26, 2027"). */
export function usernameTooSoonMessage(changeableAt: string): string {
  return `You can change your username again on ${IST_DATE.format(new Date(changeableAt))}.`;
}
