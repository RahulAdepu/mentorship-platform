import {
  BarChart3,
  Calendar,
  ClipboardCheck,
  History,
  LayoutDashboard,
  Settings,
  Shield,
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
  phaseBadge?: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  {
    label: 'Admin Home',
    to: '/admin',
    icon: LayoutDashboard,
    roles: ['FOUNDER', 'CO_FOUNDER'],
  },
  {
    label: 'Tech Ops',
    to: '/ops',
    icon: Wrench,
    roles: ['FOUNDER', 'CO_FOUNDER'],
    phaseBadge: 'P8',
  },
  {
    label: 'Schedule & Slots',
    to: '/admin/schedule',
    icon: Calendar,
    roles: ['FOUNDER', 'CO_FOUNDER'],
  },
  {
    label: 'Users & RBAC',
    to: '/admin/users',
    icon: Users,
    roles: ['FOUNDER', 'CO_FOUNDER'],
  },
  {
    label: 'Reports',
    to: '/reports',
    icon: BarChart3,
    roles: ['FOUNDER', 'CO_FOUNDER'],
    phaseBadge: 'P10',
  },
  {
    label: 'Settings',
    to: '/admin/settings',
    icon: Settings,
    roles: ['FOUNDER', 'CO_FOUNDER'],
    phaseBadge: 'P6',
  },
  {
    label: 'My Schedule',
    to: '/interviewer',
    icon: Calendar,
    roles: ['INTERVIEWER'],
  },
  {
    label: 'Evaluations',
    to: '/interviewer/evaluations',
    icon: ClipboardCheck,
    roles: ['INTERVIEWER'],
    phaseBadge: 'P7',
  },
  {
    label: 'Candidate Home',
    to: '/candidate',
    icon: LayoutDashboard,
    roles: ['CANDIDATE'],
  },
  {
    label: 'Book Slot',
    to: '/candidate/slots',
    icon: Calendar,
    roles: ['CANDIDATE'],
  },
  {
    label: 'History & Results',
    to: '/candidate/history',
    icon: History,
    roles: ['CANDIDATE'],
  },
  {
    label: 'Security & RBAC',
    to: '/security',
    icon: Shield,
    roles: ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'],
  },
];

export function getNavItemsForRole(role: Role): NavItem[] {
  return NAV_ITEMS.filter((item) => item.roles.includes(role));
}
