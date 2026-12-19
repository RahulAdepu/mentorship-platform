export type Role = 'FOUNDER' | 'CO_FOUNDER' | 'INTERVIEWER' | 'CANDIDATE';

export type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'INVITED';

export type SlotStatus = 'OPEN' | 'FULL' | 'BLOCKED' | 'CANCELLED';

export type SlotType = 'INTERVIEW' | 'BREAK';

export type BookingStatus =
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'RESCHEDULED'
  | 'COMPLETED'
  | 'NO_SHOW';

export type AttendanceStatus = 'PENDING' | 'PRESENT' | 'LATE' | 'NO_SHOW' | 'EXCUSED';

export type EvaluationOutcome =
  | 'STRONG_YES'
  | 'YES'
  | 'MAYBE'
  | 'NO'
  | 'NEEDS_FOLLOWUP';

export type WaitlistStatus = 'WAITING' | 'OFFERED' | 'CONVERTED' | 'EXPIRED' | 'CANCELLED';

export type SwitchRequestStatus =
  | 'PENDING'
  | 'COUNTERPARTY_ACCEPTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELLED';

export type ChangeRequestPriority = 'P0' | 'P1' | 'P2' | 'P3';

export type ChangeRequestStatus =
  | 'PROPOSED'
  | 'TRIAGED'
  | 'IN_PROGRESS'
  | 'IN_REVIEW'
  | 'APPROVED'
  | 'DEPLOYED'
  | 'REJECTED';

export type DemoStatus = 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';

export type NotificationChannel = 'EMAIL' | 'CALENDAR';

export type NotificationStatus = 'PENDING' | 'SENT' | 'FAILED' | 'DEAD_LETTER';

export type CalendarSyncStatus = 'NOT_STARTED' | 'PENDING' | 'SYNCED' | 'FAILED';

export type RegistrationMode = 'INVITE_ONLY' | 'OPEN_SELF_SIGNUP';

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
  lastLoginAt: string | null;
}

export interface UserRecord extends BaseRecord, UserDTO {}

export interface SessionRecord {
  tokenHash: string;
  userId: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface AuthChallengeRecord {
  id: string;
  email: string;
  codeHash: string;
  expiresAt: string;
  attempts: number;
  consumedAt: string | null;
  createdAt: string;
}

export interface CandidateRecord extends BaseRecord {
  userId: string;
  cohort: string;
  track: string;
  phone: string;
  profileLink: string;
  adminNotes: string;
  status: 'ACTIVE' | 'ARCHIVED';
}

export interface InterviewerRecord extends BaseRecord {
  userId: string;
  specialties: string[];
  maxDailyInterviews: number;
  meetingLink: string;
  isActive: boolean;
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

export interface BookingRecord extends BaseRecord {
  slotId: string;
  candidateId: string;
  interviewerId: string | null;
  status: BookingStatus;
  attendance: AttendanceStatus;
  topicNote: string;
  cancelReason: string;
  calendarEventId: string | null;
  calendarSyncStatus: CalendarSyncStatus;
  rescheduledFromId: string | null;
  idempotencyKey: string;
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
  reason: string;
  status: SwitchRequestStatus;
  reviewNote: string;
  createdAt: string;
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
}

export interface AuditLogRecord extends AuditEventDTO {
  diffSanitizedJson: string;
}

export interface SystemSettingRecord {
  key: string;
  valueJson: string;
  updatedBy: string;
  updatedAt: string;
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
  mode: 'local' | 'gas';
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
  | 'ops.cr_manage'
  | 'ops.demos_manage'
  | 'reports.export'
  | 'audit.view'
  | 'notifications.manage';
