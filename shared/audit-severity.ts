/**
 * Importance of each audit action (docs/RUNBOOK.md "Audit log and data retention"). The ONE place the
 * mapping lives: the Worker stamps audit_logs.severity from it (api/src/db/audit.ts), the local
 * adapters use it, and migrations/0010_audit_severity.sql backfilled existing rows with the same lists
 * (a test checks the migration still agrees with this file).
 *
 *   CRITICAL  changes who can do what or what everyone sees: roles, suspensions, identity (email),
 *             invites revoked, settings, ownership, exports, admin overrides of the queue or slots
 *   HIGH      day-to-day records people depend on: bookings, waitlist, evaluations, profiles, invites
 *   MEDIUM    routine activity: sign-in, sign-out, automatic updates, housekeeping
 *
 * Every action string passed to appendAudit/auditStatement/recordAudit must be listed here
 * (api/src/db/audit-severity.test.ts scans the code). Unknown actions fall back to HIGH.
 */

export const AUDIT_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM'] as const;
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

export const DEFAULT_AUDIT_SEVERITY: AuditSeverity = 'HIGH';

export const AUDIT_ACTION_SEVERITY = {
  // Permissions, identity and access
  'users.updateRole': 'CRITICAL',
  'users.updateStatus': 'CRITICAL',
  // Renames and email changes share this action; an email change revokes sessions, so CRITICAL.
  'users.updateDetails': 'CRITICAL',
  'users.revokeInvite': 'CRITICAL',
  'ownership.transfer': 'CRITICAL',
  'user.founder_bootstrap': 'CRITICAL',
  // Two accounts merged into one (docs/ACCOUNT_MERGE.md): irreversible, moves another person's data
  'users.merge': 'CRITICAL',
  // A founder removed someone's username (docs/USERNAMES.md): changes what every candidate sees
  'users.clearUsername': 'CRITICAL',
  // Platform-wide settings, exports and admin overrides
  'settings.update': 'CRITICAL',
  'reports.export': 'CRITICAL',
  'notifications.retry': 'CRITICAL',
  // A founder started a database backup by hand (docs/BACKUPS.md): copies everyone's data
  'ops.backupManual': 'CRITICAL',
  'slots.generateSaturday': 'CRITICAL',
  'slots.update': 'CRITICAL',
  // Access requests: an approval creates an account (CRITICAL), a denial is a decision about a person
  'request.approved': 'CRITICAL',
  'request.denied': 'HIGH',

  // Bookings and their decisions
  'bookings.create': 'HIGH',
  'bookings.cancel': 'HIGH',
  'bookings.reschedule': 'HIGH',
  'bookings.manualCreate': 'HIGH',
  'bookings.assignInterviewer': 'HIGH',
  'bookings.autoAssignInterviewer': 'HIGH',
  'bookings.markAttendance': 'HIGH',
  'switchRequests.create': 'HIGH',
  'switchRequests.cancel': 'HIGH',
  'switchRequests.review': 'HIGH',
  // Peer swaps (docs/SLOT_SWAPS.md): the counterparty accepts (bookings trade slots) or declines
  'switchRequests.swap': 'HIGH',
  'switchRequests.decline': 'HIGH',
  'waitlist.join': 'HIGH',
  'waitlist.leave': 'HIGH',
  'waitlist.updateStatus': 'HIGH',
  // Evaluations
  'evaluations.save': 'HIGH',
  'evaluations.publish': 'HIGH',
  'evaluations.unpublish': 'HIGH',
  // People and profiles
  'users.invite': 'HIGH',
  'users.resendInvite': 'HIGH',
  'profile.updateSelf': 'HIGH',
  // A candidate chose or changed the username other candidates see (docs/USERNAMES.md)
  'profile.usernameSet': 'HIGH',
  // Team operations
  'demos.create': 'HIGH',
  'demos.update': 'HIGH',
  'changeRequests.create': 'HIGH',
  'changeRequests.update': 'HIGH',

  // Routine
  'auth.login': 'MEDIUM',
  'auth.logout': 'MEDIUM',
  'request.submitted': 'MEDIUM',
  'profile.timezoneAuto': 'MEDIUM',
  'retention.cleanup': 'MEDIUM',
  // A backup run finished or failed (docs/BACKUPS.md); written by the system
  'ops.backup': 'MEDIUM',
} as const satisfies Record<string, AuditSeverity>;

export type KnownAuditAction = keyof typeof AUDIT_ACTION_SEVERITY;

export function auditSeverityOf(action: string): AuditSeverity {
  return Object.prototype.hasOwnProperty.call(AUDIT_ACTION_SEVERITY, action)
    ? AUDIT_ACTION_SEVERITY[action as KnownAuditAction]
    : DEFAULT_AUDIT_SEVERITY;
}

/** Actions with the given severity, sorted (used by the migration-agreement test and filters). */
export function auditActionsWithSeverity(severity: AuditSeverity): string[] {
  return Object.entries(AUDIT_ACTION_SEVERITY)
    .filter(([, s]) => s === severity)
    .map(([a]) => a)
    .sort();
}
