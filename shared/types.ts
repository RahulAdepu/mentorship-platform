// Shared types between frontend and API — single source of truth.
// Re-exports everything from the existing domain types plus API contract types.
// The frontend's src/types/domain.ts and src/services/contract.ts remain canonical
// until the full migration; this file re-declares the subset the API needs.

export type Role = 'FOUNDER' | 'CO_FOUNDER' | 'INTERVIEWER' | 'CANDIDATE';
export type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'INVITED';
export type SlotStatus = 'OPEN' | 'FULL' | 'BLOCKED' | 'CANCELLED';
export type SlotType = 'INTERVIEW' | 'BREAK';
export type BookingStatus = 'CONFIRMED' | 'CANCELLED' | 'RESCHEDULED' | 'COMPLETED' | 'NO_SHOW';
export type AttendanceStatus = 'PENDING' | 'PRESENT' | 'LATE' | 'NO_SHOW' | 'EXCUSED';
export type EvaluationOutcome = 'STRONG_YES' | 'YES' | 'MAYBE' | 'NO' | 'NEEDS_FOLLOWUP';
export type WaitlistStatus = 'WAITING' | 'OFFERED' | 'CONVERTED' | 'EXPIRED' | 'CANCELLED';
export type SwitchRequestStatus = 'PENDING' | 'COUNTERPARTY_ACCEPTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type ChangeRequestPriority = 'P0' | 'P1' | 'P2' | 'P3';
export type ChangeRequestStatus =
  'PROPOSED' | 'TRIAGED' | 'IN_PROGRESS' | 'IN_REVIEW' | 'APPROVED' | 'DEPLOYED' | 'REJECTED';
export type DemoStatus = 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';
export type NotificationChannel = 'EMAIL' | 'CALENDAR';
export type NotificationStatus = 'PENDING' | 'SENT' | 'FAILED' | 'DEAD_LETTER';
export type CalendarSyncStatus = 'NOT_STARTED' | 'PENDING' | 'SYNCED' | 'FAILED';
export type RegistrationMode = 'INVITE_ONLY' | 'OPEN_SELF_SIGNUP';
export type ExportKind = 'bookings' | 'evaluations' | 'interviewers';
/**
 * Where users.timezone came from: 'default' (never set: Asia/Kolkata from signup or invite), 'auto'
 * (the browser's zone, synced on sign-in) or 'manual' (chosen in My Profile; never auto-overwritten).
 */
export type TimezoneSource = 'default' | 'auto' | 'manual';

export type Permission =
  | 'ownership.manage'
  | 'users.manage'
  | 'settings.manage'
  | 'slots.manage'
  | 'slots.view'
  | 'bookings.manage_all'
  | 'bookings.view_assigned'
  | 'bookings.book_self'
  | 'evaluations.submit'
  | 'evaluations.view_private'
  | 'evaluations.publish'
  | 'results.view_own'
  | 'waitlist.manage_all'
  | 'waitlist.join_self'
  | 'switch_requests.approve'
  | 'switch_requests.create'
  | 'switch_requests.respond'
  | 'ops.cr_manage'
  | 'ops.demos_manage'
  | 'reports.export'
  | 'audit.view'
  | 'notifications.manage'
  | 'users.merge'
  | 'users.clear_username'
  | 'ops.backups_view'
  | 'ops.backups_run';

export interface CriterionScore {
  criterionId: string;
  label: string;
  score: number;
  maxScore: number;
}

export interface PanelBreakSetting {
  id: string;
  label: string;
  startMinuteIst: number;
  endMinuteIst: number;
}

export interface PlatformSettings {
  bookingsOpen: boolean;
  registrationMode: RegistrationMode;
  defaultDurationMin: 45 | 60;
  bufferMinutes: number;
  windowStartHourIst: number;
  windowEndHourIst: number;
  cancelCutoffHours: number;
  bookingDeadlineHours: number;
  maxActiveBookingsPerCandidate: number;
  defaultCapacityPerSlot: number;
  defaultBreaks: PanelBreakSetting[];
  defaultRubric: Array<{ id: string; label: string; maxScore: number }>;
  /** Minutes before an interview to email a reminder (0 = off). Server default 120. */
  reminderLeadMinutes?: number;
  /**
   * When true, FOUNDER and CO_FOUNDER accounts can also be assigned as interviewers. Default false:
   * only INTERVIEWER accounts interview (docs/INTERVIEWER_ASSIGNMENT.md).
   */
  foundersCanInterview?: boolean;
  /**
   * When true (the default), a new booking is given a free interviewer automatically; when nobody is
   * free it stays unassigned for an admin (shared/auto-assign.ts, docs/INTERVIEWER_ASSIGNMENT.md).
   */
  autoAssignInterviewers?: boolean;
}

export type ApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'CONFLICT'
  | 'DUPLICATE_BOOKING'
  | 'SLOT_FULL'
  | 'USERNAME_REQUIRED'
  | 'CUTOFF_PASSED'
  | 'RATE_LIMITED'
  | 'BUSY_RETRY'
  | 'INTEGRATION_FAILED'
  | 'INTERNAL_ERROR';

export interface ApiError {
  code: ApiErrorCode;
  message: string;
}

export type ApiResult<T> = { ok: true; requestId: string; data: T } | { ok: false; requestId: string; error: ApiError };

/** Importance of an audit entry (mapping: shared/audit-severity.ts). */
export type { AuditSeverity } from './audit-severity';
