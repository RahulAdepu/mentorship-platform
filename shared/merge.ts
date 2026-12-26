// Account merge (docs/ACCOUNT_MERGE.md): the request/response shapes shared by the Worker API, the
// local demo backend and the Users page wizard, plus the pure rules both backends apply the same way.
import type { Role, UserStatus, TimezoneSource } from './types';

/** The account row as the wizard shows it (same fields as UserDTO, plus the merge columns). */
export interface MergeUserDTO {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  emailVerified: boolean;
  status: UserStatus;
  timezone: string;
  timezoneSource?: TimezoneSource;
  lastLoginAt: string | null;
  createdAt?: string;
  updatedAt?: string;
  mergedIntoId?: string | null;
  mergedAt?: string | null;
}

export interface MergeAccountSummaryDTO {
  user: MergeUserDTO;
  /** Bookings as candidate or interviewer, any status. */
  bookingsTotal: number;
  upcomingBookings: number;
  hasProfile: boolean;
  /** Extra sign-in addresses this account already has (from earlier merges). */
  aliases: string[];
  /** Optimistic-concurrency token: send it back as keepVersion / removeVersion. */
  version: string;
}

/** Reasons the merge cannot run at all. The admin has to change something first. */
export type MergeBlockerCode =
  | 'SAME_ACCOUNT'
  | 'NOT_FOUND'
  | 'FOUNDER'
  | 'ACTOR_IS_DUPLICATE'
  | 'ROLE_MISMATCH'
  | 'ALREADY_MERGED'
  | 'EVALUATION_SAME_BOOKING';

export interface MergeBlockerDTO {
  code: MergeBlockerCode;
  message: string;
}

/** Clashes the merge resolves itself, by the documented rules; the preview lists each one. */
export type MergeConflictKind =
  | 'BOOKING_SAME_SLOT'
  | 'BOOKING_SAME_TIME'
  | 'BOOKING_LIMIT'
  | 'WAITLIST_SAME_DATE'
  | 'SWITCH_REQUEST_CLOSED'
  | 'SLOT_ASSIGNMENT_DUPLICATE'
  | 'SELF_INTERVIEW'
  | 'PROFILE_BOTH';

export interface MergeConflictDTO {
  kind: MergeConflictKind;
  /** What clashes, in plain words. */
  message: string;
  /** What the merge will do about it. */
  resolution: string;
  /** The row the resolution changes, when there is one (e.g. the booking that gets cancelled). */
  entityId?: string;
}

export interface MergeMoveDTO {
  /** table.column, e.g. bookings.candidate_id */
  key: string;
  label: string;
  count: number;
}

export const PROFILE_MERGE_FIELDS = [
  'headline',
  'bio',
  'location',
  'phone',
  'linkedinUrl',
  'githubUrl',
  'portfolioUrl',
  'yearsExperience',
  'skills',
  'experience',
  'education',
] as const;
export type ProfileMergeField = (typeof PROFILE_MERGE_FIELDS)[number];
export type ProfileChoice = 'keep' | 'remove';
export type ProfileChoices = Partial<Record<ProfileMergeField, ProfileChoice>>;

export const PROFILE_FIELD_LABELS: Record<ProfileMergeField, string> = {
  headline: 'Headline',
  bio: 'About',
  location: 'Location',
  phone: 'Phone',
  linkedinUrl: 'LinkedIn',
  githubUrl: 'GitHub',
  portfolioUrl: 'Portfolio',
  yearsExperience: 'Years of experience',
  skills: 'Skills',
  experience: 'Experience',
  education: 'Education',
};

/** DB column of each profile field (user_profiles). */
export const PROFILE_FIELD_COLUMNS: Record<ProfileMergeField, string> = {
  headline: 'headline',
  bio: 'bio',
  location: 'location',
  phone: 'phone',
  linkedinUrl: 'linkedin_url',
  githubUrl: 'github_url',
  portfolioUrl: 'portfolio_url',
  yearsExperience: 'years_experience',
  skills: 'skills',
  experience: 'experience',
  education: 'education',
};

export interface ProfileFieldDiffDTO {
  field: ProfileMergeField;
  label: string;
  /** Short display text ('' when empty). */
  keepValue: string;
  removeValue: string;
  /** The rule's choice: the kept account's value, unless it is empty and the duplicate's is not. */
  defaultChoice: ProfileChoice;
  /** False when both say the same thing (nothing to choose). */
  differs: boolean;
}

export interface MergePreviewDTO {
  keep: MergeAccountSummaryDTO;
  remove: MergeAccountSummaryDTO;
  canMerge: boolean;
  blockers: MergeBlockerDTO[];
  conflicts: MergeConflictDTO[];
  /** Rows that move from the duplicate to the kept account (only non-zero counts). */
  moves: MergeMoveDTO[];
  profile: {
    keepHasProfile: boolean;
    removeHasProfile: boolean;
    /** Only when both accounts have a profile: the per-field choice the admin can change. */
    fields: ProfileFieldDiffDTO[];
  };
  /** Addresses that will sign in to the kept account after the merge (its own email first). */
  signInEmailsAfter: string[];
  /** Sessions of the duplicate that get revoked. */
  sessionsToRevoke: number;
  warnings: string[];
}

export interface MergeAccountsPayload {
  keepId: string;
  removeId: string;
  /** Must equal the duplicate account's email (case-insensitive). */
  confirmEmail: string;
  /** The `version` of each account from the preview; a mismatch is a 409 with a fresh preview. */
  keepVersion: string;
  removeVersion: string;
  /** Only used when both accounts have a profile; fields left out follow the default rule. */
  profileChoices?: ProfileChoices;
}

export interface MergeResultDTO {
  mergeId: string;
  keep: MergeUserDTO;
  removedId: string;
  /** The duplicate's former email, now a sign-in alias of the kept account. */
  removedEmail: string;
  moved: MergeMoveDTO[];
  conflictsResolved: number;
  sessionsRevoked: number;
  signInEmails: string[];
}

/** A merged-away account's email is replaced with this, so the real address is free again. */
export const tombstoneEmail = (userId: string) => `merged+${userId}@invalid.local`;
export const isTombstoneEmail = (email: string) => /^merged\+[^@]+@invalid\.local$/i.test(email);

/** Empty for the purpose of "fill empty fields from the duplicate". */
export function isEmptyProfileValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '' || value.trim() === '[]';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** The default per-field rule: keep the primary's value; take the duplicate's only when the primary's is empty. */
export function defaultProfileChoice(keepValue: unknown, removeValue: unknown): ProfileChoice {
  return isEmptyProfileValue(keepValue) && !isEmptyProfileValue(removeValue) ? 'remove' : 'keep';
}

function listOf(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Short, human display text of a profile value for the side-by-side diff. */
export function profileValueText(field: ProfileMergeField, raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (field === 'skills') {
    const items = listOf(raw)
      .map((s) => String((s as { name?: unknown })?.name ?? ''))
      .filter(Boolean);
    return items.length ? `${items.length} — ${items.slice(0, 4).join(', ')}${items.length > 4 ? '…' : ''}` : '';
  }
  if (field === 'experience') {
    const items = listOf(raw).map((e) => {
      const r = e as { title?: unknown; company?: unknown };
      return [r.title, r.company].filter(Boolean).map(String).join(' at ');
    });
    return items.length ? `${items.length} — ${items.slice(0, 2).join('; ')}${items.length > 2 ? '…' : ''}` : '';
  }
  if (field === 'education') {
    const items = listOf(raw).map((e) => String((e as { institution?: unknown })?.institution ?? ''));
    return items.length ? `${items.length} — ${items.slice(0, 2).join('; ')}${items.length > 2 ? '…' : ''}` : '';
  }
  const text = String(raw).trim();
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

/** The per-field diff for two stored profiles (values keyed by ProfileMergeField). */
export function profileFieldDiffs(
  keep: Partial<Record<ProfileMergeField, unknown>>,
  remove: Partial<Record<ProfileMergeField, unknown>>,
): ProfileFieldDiffDTO[] {
  return PROFILE_MERGE_FIELDS.map((field) => {
    const keepValue = profileValueText(field, keep[field]);
    const removeValue = profileValueText(field, remove[field]);
    const differs =
      JSON.stringify(normalizeForCompare(keep[field])) !== JSON.stringify(normalizeForCompare(remove[field]));
    return {
      field,
      label: PROFILE_FIELD_LABELS[field],
      keepValue,
      removeValue,
      defaultChoice: defaultProfileChoice(keep[field], remove[field]),
      differs,
    };
  });
}

function normalizeForCompare(raw: unknown): unknown {
  if (raw === undefined || raw === '') return null;
  if (typeof raw === 'string' && raw.trim().startsWith('[')) return listOf(raw);
  return raw;
}

/** Validates the profileChoices of a merge request; unknown fields or values are refused. */
export function parseProfileChoices(
  raw: unknown,
): { ok: true; value: ProfileChoices } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: {} };
  if (typeof raw !== 'object' || Array.isArray(raw))
    return { ok: false, message: 'Profile choices must be an object.' };
  const value: ProfileChoices = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(PROFILE_MERGE_FIELDS as readonly string[]).includes(k)) {
      return { ok: false, message: `Unknown profile field "${k.slice(0, 40)}".` };
    }
    if (v !== 'keep' && v !== 'remove') return { ok: false, message: 'Each profile choice must be keep or remove.' };
    value[k as ProfileMergeField] = v;
  }
  return { ok: true, value };
}

/** The final choice for every field: the admin's choice, else the default rule. */
export function resolveProfileChoices(
  diffs: ProfileFieldDiffDTO[],
  choices: ProfileChoices,
): Record<ProfileMergeField, ProfileChoice> {
  const out = {} as Record<ProfileMergeField, ProfileChoice>;
  for (const d of diffs) out[d.field] = choices[d.field] ?? d.defaultChoice;
  return out;
}

/** Two time ranges (ISO strings) overlap. */
export const rangesOverlap = (aStart: string, aEnd: string, bStart: string, bEnd: string) =>
  aStart < bEnd && bStart < aEnd;

export const MERGE_BLOCKER_TEXT = {
  SAME_ACCOUNT: 'Choose two different accounts.',
  FOUNDER: 'A Founder account cannot be merged away. Keep the Founder account and merge the other one into it.',
  ACTOR_IS_DUPLICATE: 'You cannot merge away the account you are signed in with.',
  ALREADY_MERGED: 'This account was already merged into another account.',
} as const;

/** Roles must match; the admin changes one account's role first if they differ (documented decision). */
export function roleMismatchMessage(keepRole: Role, removeRole: Role, labels: Record<Role, string>): string {
  return `The accounts have different roles (${labels[keepRole]} and ${labels[removeRole]}). Change one account's role so both match, then merge.`;
}
