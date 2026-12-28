import type { Permission, Role } from '@/types/domain';

export const ROLE_LABELS: Record<Role, string> = {
  FOUNDER: 'Founder',
  CO_FOUNDER: 'Co-Founder',
  INTERVIEWER: 'Interviewer',
  CANDIDATE: 'Candidate',
};

/**
 * UX-only mirror of docs/RBAC_MATRIX.md.
 * Authoritative authorization is ALWAYS enforced server-side.
 */
const PERMISSION_MAP: Record<Permission, readonly Role[]> = {
  'ownership.manage': ['FOUNDER'],
  'users.manage': ['FOUNDER', 'CO_FOUNDER'],
  'settings.manage': ['FOUNDER', 'CO_FOUNDER'],
  'slots.manage': ['FOUNDER', 'CO_FOUNDER'],
  'slots.view': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'],
  'bookings.manage_all': ['FOUNDER', 'CO_FOUNDER'],
  'bookings.view_assigned': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER'],
  'bookings.book_self': ['FOUNDER', 'CO_FOUNDER', 'CANDIDATE'],
  'evaluations.submit': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER'],
  'evaluations.view_private': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER'],
  'evaluations.publish': ['FOUNDER', 'CO_FOUNDER'],
  'results.view_own': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'],
  'waitlist.manage_all': ['FOUNDER', 'CO_FOUNDER'],
  'waitlist.join_self': ['FOUNDER', 'CO_FOUNDER', 'CANDIDATE'],
  'switch_requests.approve': ['FOUNDER', 'CO_FOUNDER'],
  'switch_requests.create': ['FOUNDER', 'CO_FOUNDER', 'CANDIDATE'],
  // Accept or decline a peer swap asked of your own booking (docs/SLOT_SWAPS.md).
  'switch_requests.respond': ['FOUNDER', 'CO_FOUNDER', 'CANDIDATE'],
  'ops.cr_manage': ['FOUNDER', 'CO_FOUNDER'],
  'ops.demos_manage': ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER'],
  'reports.export': ['FOUNDER', 'CO_FOUNDER'],
  'audit.view': ['FOUNDER', 'CO_FOUNDER'],
  'notifications.manage': ['FOUNDER', 'CO_FOUNDER'],
  // Merging two accounts (docs/ACCOUNT_MERGE.md): Founder only, irreversible.
  'users.merge': ['FOUNDER'],
  // Clearing an offensive username (docs/USERNAMES.md): Founder only; the person chooses a new one.
  'users.clear_username': ['FOUNDER'],
  // Database backups (docs/BACKUPS.md): admins see them; only the Founder starts one by hand.
  'ops.backups_view': ['FOUNDER', 'CO_FOUNDER'],
  'ops.backups_run': ['FOUNDER'],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return PERMISSION_MAP[permission].includes(role);
}

export function isAdminRole(role: Role): boolean {
  return role === 'FOUNDER' || role === 'CO_FOUNDER';
}

export function getHomeRouteForRole(role: Role): string {
  switch (role) {
    case 'FOUNDER':
    case 'CO_FOUNDER':
      return '/admin';
    case 'INTERVIEWER':
      return '/interviewer';
    case 'CANDIDATE':
      return '/candidate';
  }
}
