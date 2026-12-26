import type { BadgeTone } from '@/components/ui/Badge';
import type { AuditSeverity } from '../../../shared/audit-severity';

export const SEVERITY_LABEL: Record<AuditSeverity, string> = { CRITICAL: 'Critical', HIGH: 'High', MEDIUM: 'Medium' };
export const SEVERITY_TONE: Record<AuditSeverity, BadgeTone> = {
  CRITICAL: 'danger',
  HIGH: 'warning',
  MEDIUM: 'neutral',
};
export const SEVERITY_HELP: Record<AuditSeverity, string> = {
  CRITICAL: 'Roles, suspensions, email changes, settings, exports and admin overrides',
  HIGH: 'Bookings, waitlist, evaluations, profiles and invites',
  MEDIUM: 'Sign-ins, sign-outs and automatic housekeeping',
};
