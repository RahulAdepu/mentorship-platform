import type { AuditSeverity, TimezoneSource } from '../../shared/types';

export type Role = 'FOUNDER' | 'CO_FOUNDER' | 'INTERVIEWER' | 'CANDIDATE';

export type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'INVITED';

export type SlotStatus = 'OPEN' | 'FULL' | 'BLOCKED' | 'CANCELLED';

export type SlotType = 'INTERVIEW' | 'BREAK';

export type BookingStatus = 'CONFIRMED' | 'CANCELLED' | 'RESCHEDULED' | 'COMPLETED' | 'NO_SHOW';

export type AttendanceStatus = 'PENDING' | 'PRESENT' | 'LATE' | 'NO_SHOW' | 'EXCUSED';

export type EvaluationOutcome = 'STRONG_YES' | 'YES' | 'MAYBE' | 'NO' | 'NEEDS_FOLLOWUP';

export type WaitlistStatus = 'WAITING' | 'OFFERED' | 'CONVERTED' | 'EXPIRED' | 'CANCELLED';

// COUNTERPARTY_ACCEPTED is kept for old rows only. EXPIRED: a swap whose window closed or whose
// counterparty booking changed (docs/SLOT_SWAPS.md).
export type SwitchRequestStatus =
  'PENDING' | 'COUNTERPARTY_ACCEPTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';
/** SWAP: asked of another candidate's booking (no admin step). ADMIN: an administrator arranges the move. */
export type SwitchRequestKind = 'SWAP' | 'ADMIN';

export type ChangeRequestPriority = 'P0' | 'P1' | 'P2' | 'P3';

export type ChangeRequestStatus =
  'PROPOSED' | 'TRIAGED' | 'IN_PROGRESS' | 'IN_REVIEW' | 'APPROVED' | 'DEPLOYED' | 'REJECTED';

export type DemoStatus = 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';

export type NotificationChannel = 'EMAIL' | 'CALENDAR';

export type NotificationStatus = 'PENDING' | 'SENT' | 'FAILED' | 'DEAD_LETTER';

export type CalendarSyncStatus = 'NOT_STARTED' | 'PENDING' | 'SYNCED' | 'FAILED';

export type RegistrationMode = 'INVITE_ONLY' | 'OPEN_SELF_SIGNUP';

export type { TimezoneSource };

export interface BaseRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface UserDTO {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  emailVerified: boolean;
  status: UserStatus;
  timezone: string;
  /** 'default' | 'auto' | 'manual' (see shared/types.ts). Older responses may omit it. */
  timezoneSource?: TimezoneSource;
  lastLoginAt: string | null;
  /** Returned by the Worker; the demo backend sets it for accounts it creates. */
  createdAt?: string;
  updatedAt?: string;
  /** Only on an account merged into another one (docs/ACCOUNT_MERGE.md). */
  mergedIntoId?: string | null;
  mergedAt?: string | null;
  /** The name other candidates see as @username (docs/USERNAMES.md); null until chosen. */
  username?: string | null;
  /** When the username may change again (30 days after the last change); null when it may change now. */
  usernameChangeableAt?: string | null;
}

export interface InterviewSlotRecord extends BaseRecord {
  dateIst: string; // YYYY-MM-DD (Saturday only)
  startUtc: string;
  endUtc: string;
  durationMin: 45 | 60;
  bufferMin: number;
  capacity: number;
  bookedCount: number;
  assignedInterviewerIds: string[];
  slotType: SlotType;
  label: string;
  status: SlotStatus;
  bookingDeadlineUtc: string;
}

export interface SlotDTO {
  id: string;
  dateIst: string;
  startUtc: string;
  endUtc: string;
  durationMin: 45 | 60;
  bufferMin: number;
  capacity: number;
  bookedCount: number;
  availableSeats: number;
  slotType: SlotType;
  label: string;
  status: SlotStatus;
  bookingDeadlineUtc: string;
  /** The confirmed booking's candidate as "@tony_dev" ("Booked" before they choose a username); null when free or a break. */
  holderName: string | null;
  /** True when the viewer holds a confirmed booking in this slot. */
  heldByMe: boolean;
}

export interface BookingDTO {
  id: string;
  slotId: string;
  slotDateIst: string;
  slotStartUtc: string;
  slotEndUtc: string;
  slotDurationMin: 45 | 60;
  slotLabel: string;
  candidateId: string;
  candidateName?: string;
  candidateEmail?: string;
  interviewerId?: string | null;
  interviewerName?: string | null;
  status: BookingStatus;
  attendance: AttendanceStatus;
  topicNote: string;
  cancelReason: string;
  calendarSyncStatus: CalendarSyncStatus;
  rescheduledFromId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CriterionScore {
  criterionId: string;
  label: string;
  score: number; // 1..5
  maxScore: number;
}

/**
 * Candidate-safe published evaluation DTO.
 * NEVER includes privateNotes, interviewer internal IDs, or unpublished drafts.
 */
export interface PublishedEvaluationDTO {
  id: string;
  bookingId: string;
  slotDateIst: string;
  slotLabel: string;
  criteriaScores: CriterionScore[];
  overallScore: number;
  outcome: EvaluationOutcome;
  candidateFeedback: string;
  publishedAt: string;
}

export interface WaitlistDTO {
  id: string;
  candidateId: string;
  candidateName?: string;
  targetDateIst: string;
  preferredSlotId: string | null;
  preferredSlotLabel: string | null;
  status: WaitlistStatus;
  position: number;
  offerExpiresAt: string | null;
  createdAt: string;
}

export interface SlotSwitchRequestDTO {
  id: string;
  requesterBookingId: string;
  requesterId: string;
  requesterName?: string;
  currentSlotLabel: string;
  targetSlotId: string | null;
  targetSlotLabel: string | null;
  /** UTC start/end of the requester's slot and of the target slot (null when the slot is gone). */
  currentSlotStartUtc: string | null;
  currentSlotEndUtc: string | null;
  targetSlotStartUtc: string | null;
  targetSlotEndUtc: string | null;
  reason: string;
  status: SwitchRequestStatus;
  reviewNote: string;
  createdAt: string;
  kind: SwitchRequestKind;
  /** The booking a swap is asked of; null for an admin request. */
  counterpartyBookingId: string | null;
  /** "@tony_dev" for candidates (staff get the real name); null for an admin request. */
  counterpartyName: string | null;
  /** The requester as "@ram_k" ("Booked" without a username), for the counterparty's view. */
  requesterShortName: string | null;
  /** Staff list only: the usernames behind the names (docs/USERNAMES.md). */
  requesterUsername?: string | null;
  counterpartyUsername?: string | null;
  /** Earlier of the two slots' booking cut-offs; null for an admin request. */
  expiresAt: string | null;
}

export interface EvaluationRecord extends BaseRecord {
  bookingId: string;
  interviewerId: string;
  criteriaScores: CriterionScore[];
  overallScore: number;
  outcome: EvaluationOutcome;
  privateNotes: string; // NEVER serialized to Candidate DTO
  candidateFeedback: string;
  isPublished: boolean;
  publishedAt: string | null;
  publishedBy: string | null;
}

export interface WaitlistRecord extends BaseRecord {
  candidateId: string;
  targetDateIst: string;
  preferredSlotId: string | null;
  status: WaitlistStatus;
  position: number;
  offerExpiresAt: string | null;
}

export interface SlotSwitchRequestRecord extends BaseRecord {
  requesterBookingId: string;
  requesterId: string;
  targetSlotId: string | null;
  counterpartyBookingId: string | null;
  reason: string;
  status: SwitchRequestStatus;
  reviewedBy: string | null;
  reviewNote: string;
}

export interface ChangeRequestRecord extends BaseRecord {
  title: string;
  description: string;
  category: string;
  priority: ChangeRequestPriority;
  status: ChangeRequestStatus;
  requestedBy: string;
  assignedTo: string | null;
  devNotes: string;
  qaNotes: string;
}

export interface TechnicalDemoRecord extends BaseRecord {
  title: string;
  presenterId: string;
  startUtc: string;
  endUtc: string;
  meetingLink: string;
  attendeeIds: string[];
  status: DemoStatus;
  summaryNotes: string;
  calendarEventId: string | null;
  calendarSyncStatus: CalendarSyncStatus;
}

export interface NotificationRecord extends BaseRecord {
  eventKey: string; // Unique idempotency key preventing duplicate sends
  channel: NotificationChannel;
  recipientEmail: string;
  template: string;
  payloadJson: string;
  status: NotificationStatus;
  attempts: number;
  lastError: string;
  nextRetryAt: string | null;
  sentAt: string | null;
}

export interface AuditEventDTO {
  id: string;
  timestampUtc: string;
  actorId: string;
  actorRole: Role;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  /** CRITICAL | HIGH | MEDIUM. Older responses may omit it; use auditSeverityOf(action) then. */
  severity?: AuditSeverity;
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
  windowStartHourIst: number; // 9
  windowEndHourIst: number; // 20
  cancelCutoffHours: number;
  bookingDeadlineHours: number;
  maxActiveBookingsPerCandidate: number;
  defaultCapacityPerSlot: number;
  defaultBreaks: PanelBreakSetting[];
  defaultRubric: Array<{ id: string; label: string; maxScore: number }>;
  /** FOUNDER and CO_FOUNDER can also be assigned as interviewers (default false; docs/INTERVIEWER_ASSIGNMENT.md). */
  foundersCanInterview?: boolean;
  /** New bookings get a free interviewer automatically (default true; shared/auto-assign.ts). */
  autoAssignInterviewers?: boolean;
}

/** Staff-only evaluation view. Contains privateNotes: NEVER return to candidates. */
export interface EvaluationDTO {
  id: string;
  bookingId: string;
  candidateName: string;
  slotDateIst: string;
  slotLabel: string;
  interviewerId: string;
  interviewerName: string;
  criteriaScores: CriterionScore[];
  overallScore: number;
  outcome: EvaluationOutcome;
  privateNotes: string;
  candidateFeedback: string;
  isPublished: boolean;
  publishedAt: string | null;
  updatedAt: string;
}

export interface ChangeRequestDTO {
  id: string;
  title: string;
  description: string;
  category: string;
  priority: ChangeRequestPriority;
  status: ChangeRequestStatus;
  requestedByName: string;
  assignedTo: string | null;
  assignedToName: string | null;
  devNotes: string;
  qaNotes: string;
  createdAt: string;
  updatedAt: string;
}

export interface TechnicalDemoDTO {
  id: string;
  title: string;
  presenterId: string;
  presenterName: string;
  startUtc: string;
  endUtc: string;
  meetingLink: string;
  attendeeIds: string[];
  attendeeNames: string[];
  status: DemoStatus;
  summaryNotes: string;
  calendarSyncStatus: CalendarSyncStatus;
}

export interface NotificationDTO {
  id: string;
  channel: NotificationChannel;
  recipientEmail: string;
  template: string;
  status: NotificationStatus;
  attempts: number;
  lastError: string;
  nextRetryAt: string | null;
  sentAt: string | null;
  createdAt: string;
}

export interface InterviewerActivity {
  interviewerId: string;
  name: string;
  assigned: number;
  completed: number;
  evaluated: number;
  averageScore: number | null;
}

export interface ReportDTO {
  fromDateIst: string;
  toDateIst: string;
  totalBookings: number;
  bookingsByStatus: Record<BookingStatus, number>;
  attendance: Record<AttendanceStatus, number>;
  outcomes: Record<EvaluationOutcome, number>;
  seatsOffered: number;
  seatsBooked: number;
  averageScore: number | null;
  interviewers: InterviewerActivity[];
}

export type ExportKind = 'bookings' | 'evaluations' | 'interviewers';

export interface ExportDTO {
  filename: string;
  headers: string[];
  rows: Array<Array<string | number>>;
}

export interface SessionDTO {
  token: string;
  expiresAt: string;
  user: UserDTO;
}

export interface HealthDTO {
  status: 'ok';
  mode: 'local' | 'd1';
  environment: string;
  timestampUtc: string;
}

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
