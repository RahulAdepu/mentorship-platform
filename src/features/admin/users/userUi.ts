import { useEffect, useState } from 'react';
import type { Role, UserStatus } from '@/types/domain';

export const ROLE_OPTIONS: ReadonlyArray<{ value: Role; label: string }> = [
  { value: 'CANDIDATE', label: 'Candidate' },
  { value: 'INTERVIEWER', label: 'Interviewer' },
  { value: 'CO_FOUNDER', label: 'Co-Founder' },
  { value: 'FOUNDER', label: 'Founder' },
];

export const STATUS_OPTIONS: ReadonlyArray<{ value: UserStatus; label: string }> = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'INVITED', label: 'Invited' },
  { value: 'SUSPENDED', label: 'Suspended' },
];

export const STATUS_BADGE_TONE: Record<UserStatus, 'success' | 'warning' | 'danger'> = {
  ACTIVE: 'success',
  INVITED: 'warning',
  SUSPENDED: 'danger',
};

/** `value`, updated only after it has stopped changing for `ms` (search-as-you-type). */
export function useDebounced<T>(value: T, ms = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

/**
 * Audit areas that are about people and access (docs/USERS_ADMIN.md): sign-ins and sign-outs,
 * invites, role / status / name / email changes, merges, ownership, profile edits and access
 * request decisions. Bookings, evaluations, settings and the rest stay on Operations > Audit.
 */
export const IDENTITY_AUDIT_SCOPE: readonly string[] = [
  'auth.',
  'users.',
  'user.',
  'ownership.',
  'profile.',
  'request.',
];
