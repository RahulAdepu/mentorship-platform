import {
  BarChart3,
  Calendar,
  CalendarCheck2,
  ClipboardCheck,
  History,
  LayoutDashboard,
  Settings,
  UserPlus,
  UserRound,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { Role } from '@/types/domain';

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  roles: readonly Role[];
  /** Shows a live count next to the label (e.g. pending access requests). */
  badge?: 'accessRequests';
  /** Shown only while this platform setting is on (e.g. founders' own interview list). */
  requires?: 'foundersCanInterview';
}

const ADMINS: readonly Role[] = ['FOUNDER', 'CO_FOUNDER'];

/** On phones the first four items a role can see also form the bottom bar. */
export const NAV_ITEMS: readonly NavItem[] = [
  { label: 'Admin home', to: '/admin', icon: LayoutDashboard, roles: ADMINS },
  { label: 'Bookings', to: '/admin/bookings', icon: CalendarCheck2, roles: ADMINS },
  { label: 'My schedule', to: '/interviewer', icon: Calendar, roles: ['INTERVIEWER'] },
  { label: 'Evaluations', to: '/interviewer/evaluations', icon: ClipboardCheck, roles: [...ADMINS, 'INTERVIEWER'] },
  { label: 'Schedule and slots', to: '/admin/schedule', icon: Calendar, roles: ADMINS },
  { label: 'Users and access', to: '/admin/users', icon: Users, roles: ADMINS },
  { label: 'Access requests', to: '/admin/requests', icon: UserPlus, roles: ADMINS, badge: 'accessRequests' },
  { label: 'Tech Ops', to: '/ops', icon: Wrench, roles: ADMINS },
  { label: 'Reports', to: '/reports', icon: BarChart3, roles: ADMINS },
  // Founders are not interviewers by default (docs/INTERVIEWER_ASSIGNMENT.md); with 'Founders can
  // interview' on they get their own list of interviews assigned to them.
  { label: 'My interviews', to: '/interviewer', icon: Calendar, roles: ADMINS, requires: 'foundersCanInterview' },
  { label: 'Settings', to: '/admin/settings', icon: Settings, roles: ADMINS },
  { label: 'Candidate home', to: '/candidate', icon: LayoutDashboard, roles: ['CANDIDATE'] },
  { label: 'Book a slot', to: '/candidate/slots', icon: Calendar, roles: ['CANDIDATE'] },
  { label: 'History and results', to: '/candidate/history', icon: History, roles: ['CANDIDATE'] },
  { label: 'My profile', to: '/profile', icon: UserRound, roles: [...ADMINS, 'INTERVIEWER', 'CANDIDATE'] },
];

export function getNavItemsForRole(role: Role, flags: { foundersCanInterview?: boolean } = {}): NavItem[] {
  return NAV_ITEMS.filter((item) => item.roles.includes(role) && (!item.requires || Boolean(flags[item.requires])));
}
