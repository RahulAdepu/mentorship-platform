import type {
  AttendanceStatus,
  AuditEventDTO,
  BookingDTO,
  ChangeRequestDTO,
  ChangeRequestPriority,
  ChangeRequestStatus,
  DemoStatus,
  EvaluationDTO,
  EvaluationOutcome,
  ExportDTO,
  ExportKind,
  HealthDTO,
  NotificationDTO,
  PlatformSettings,
  PublishedEvaluationDTO,
  ReportDTO,
  Role,
  SessionDTO,
  SlotDTO,
  SlotStatus,
  SlotSwitchRequestDTO,
  TechnicalDemoDTO,
  UserDTO,
  UserStatus,
  WaitlistDTO,
  WaitlistStatus,
} from '@/types/domain';
import type { UpdateMyProfilePayload, UserProfileDTO } from '../../shared/profile';

export type {
  ProfileEducation,
  ProfileExperience,
  ProfileSkill,
  SkillLevel,
  UpdateMyProfilePayload,
  UserProfileDTO,
} from '../../shared/profile';

export type ApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'CONFLICT'
  | 'DUPLICATE_BOOKING'
  | 'SLOT_FULL'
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

export interface RequestOtpPayload {
  email: string;
}

export interface RequestOtpResponse {
  sent: boolean;
  expiresInSeconds: number;
  /**
   * Populated ONLY by the explicitly labeled Local Dev Adapter.
   * The Worker API never returns OTP codes to the client.
   */
  devPreviewCode?: string;
}

export interface VerifyOtpPayload {
  email: string;
  code: string;
  timezone: string;
}

export interface ListUsersFilters {
  role?: Role | 'ALL';
  status?: UserStatus | 'ALL';
  search?: string;
}

export interface InviteUserPayload {
  email: string;
  fullName: string;
  role: Role;
  timezone?: string;
}

export interface UpdateUserRolePayload {
  userId: string;
  role: Role;
}

export interface UpdateUserStatusPayload {
  userId: string;
  status: Extract<UserStatus, 'ACTIVE' | 'SUSPENDED'>;
}

export interface TransferOwnershipPayload {
  targetUserId: string;
  confirmEmail: string;
}

export interface UpdateSelfProfilePayload {
  fullName: string;
  timezone: string;
}

export interface GenerateSaturdaySlotsPayload {
  dateIst: string;
  replaceOpenUnbooked?: boolean;
}

export interface UpdateSlotPayload {
  slotId: string;
  status?: Extract<SlotStatus, 'OPEN' | 'BLOCKED' | 'CANCELLED'>;
  capacity?: number;
  label?: string;
}

export interface CreateBookingPayload {
  slotId: string;
  topicNote?: string;
  idempotencyKey: string;
}

export interface CancelBookingPayload {
  bookingId: string;
  reason: string;
}

export interface RescheduleBookingPayload {
  bookingId: string;
  newSlotId: string;
  reason: string;
  idempotencyKey: string;
}

export interface JoinWaitlistPayload {
  targetDateIst: string;
  preferredSlotId?: string | null;
}

export interface CreateSwitchRequestPayload {
  requesterBookingId: string;
  targetSlotId: string;
  reason: string;
}

export interface ManualBookingPayload {
  candidateId: string;
  slotId: string;
  topicNote?: string;
}

export interface AssignInterviewerPayload {
  bookingId: string;
  interviewerId: string | null;
}

export interface UpdateWaitlistStatusPayload {
  waitlistId: string;
  status: Extract<WaitlistStatus, 'OFFERED' | 'CONVERTED' | 'EXPIRED' | 'CANCELLED'>;
}

export interface ReviewSwitchRequestPayload {
  switchRequestId: string;
  decision: 'APPROVE' | 'REJECT';
  reviewNote?: string;
}

export interface MarkAttendancePayload {
  bookingId: string;
  attendance: Exclude<AttendanceStatus, 'PENDING'>;
}

export interface SaveEvaluationPayload {
  bookingId: string;
  /** One score per criterion in the current rubric; labels and maximums come from the server. */
  scores: Array<{ criterionId: string; score: number }>;
  outcome: EvaluationOutcome;
  privateNotes: string;
  candidateFeedback: string;
}

export interface PublishEvaluationPayload {
  evaluationId: string;
  publish: boolean;
}

export interface CreateChangeRequestPayload {
  title: string;
  description: string;
  category: string;
  priority: ChangeRequestPriority;
}

export interface UpdateChangeRequestPayload {
  changeRequestId: string;
  status?: ChangeRequestStatus;
  priority?: ChangeRequestPriority;
  assignedTo?: string | null;
  devNotes?: string;
  qaNotes?: string;
}

export interface CreateDemoPayload {
  title: string;
  presenterId: string;
  startUtc: string;
  endUtc: string;
  meetingLink: string;
  attendeeIds: string[];
}

export interface UpdateDemoPayload {
  demoId: string;
  status?: Extract<DemoStatus, 'COMPLETED' | 'CANCELLED'>;
  summaryNotes?: string;
}

export interface ReportRangePayload {
  fromDateIst: string;
  toDateIst: string;
}

export interface ExportReportPayload extends ReportRangePayload {
  kind: ExportKind;
}

export interface ApiAdapter {
  readonly mode: 'local' | 'd1';
  health(): Promise<ApiResult<HealthDTO>>;
  requestOtp(payload: RequestOtpPayload): Promise<ApiResult<RequestOtpResponse>>;
  verifyOtp(payload: VerifyOtpPayload): Promise<ApiResult<SessionDTO>>;
  getSession(token: string): Promise<ApiResult<UserDTO>>;
  logout(token: string): Promise<ApiResult<{ revoked: boolean }>>;

  // Phase 2 — Identity & RBAC
  listUsers(token: string, filters?: ListUsersFilters): Promise<ApiResult<UserDTO[]>>;
  inviteUser(token: string, payload: InviteUserPayload): Promise<ApiResult<UserDTO>>;
  updateUserRole(token: string, payload: UpdateUserRolePayload): Promise<ApiResult<UserDTO>>;
  updateUserStatus(token: string, payload: UpdateUserStatusPayload): Promise<ApiResult<UserDTO>>;
  transferOwnership(
    token: string,
    payload: TransferOwnershipPayload,
  ): Promise<ApiResult<{ previousOwner: UserDTO; newOwner: UserDTO }>>;
  updateSelfProfile(token: string, payload: UpdateSelfProfilePayload): Promise<ApiResult<UserDTO>>;
  listIdentityAudit(token: string): Promise<ApiResult<AuditEventDTO[]>>;

  // My Profile (self-service details / skills)
  getMyProfile(token: string): Promise<ApiResult<UserProfileDTO>>;
  updateMyProfile(token: string, payload: UpdateMyProfilePayload): Promise<ApiResult<UserProfileDTO>>;
  /** Read-only: admins any user, interviewers assigned candidates, candidates only themselves. */
  getUserProfile(token: string, userId: string): Promise<ApiResult<UserProfileDTO>>;

  // Phase 4 — Interview Booking & Schedule Controls
  getSettings(token: string): Promise<ApiResult<PlatformSettings>>;
  updateSettings(token: string, patch: Partial<PlatformSettings>): Promise<ApiResult<PlatformSettings>>;
  listSlots(token: string, dateIst?: string): Promise<ApiResult<SlotDTO[]>>;
  generateSaturdaySlots(token: string, payload: GenerateSaturdaySlotsPayload): Promise<ApiResult<SlotDTO[]>>;
  updateSlot(token: string, payload: UpdateSlotPayload): Promise<ApiResult<SlotDTO>>;
  createBooking(token: string, payload: CreateBookingPayload): Promise<ApiResult<BookingDTO>>;
  cancelBooking(token: string, payload: CancelBookingPayload): Promise<ApiResult<BookingDTO>>;
  rescheduleBooking(token: string, payload: RescheduleBookingPayload): Promise<ApiResult<BookingDTO>>;
  listMyBookings(token: string): Promise<ApiResult<BookingDTO[]>>;
  listAllBookings(token: string, dateIst?: string): Promise<ApiResult<BookingDTO[]>>;

  // Phase 5 — Candidate Portal (published results, waitlist, slot-switch requests)
  listMyPublishedResults(token: string): Promise<ApiResult<PublishedEvaluationDTO[]>>;
  listMyWaitlists(token: string): Promise<ApiResult<WaitlistDTO[]>>;
  joinWaitlist(token: string, payload: JoinWaitlistPayload): Promise<ApiResult<WaitlistDTO>>;
  leaveWaitlist(token: string, waitlistId: string): Promise<ApiResult<WaitlistDTO>>;
  listMySwitchRequests(token: string): Promise<ApiResult<SlotSwitchRequestDTO[]>>;
  createSwitchRequest(token: string, payload: CreateSwitchRequestPayload): Promise<ApiResult<SlotSwitchRequestDTO>>;
  cancelSwitchRequest(token: string, requestId: string): Promise<ApiResult<SlotSwitchRequestDTO>>;

  // Phase 6 — Admin Portal controls
  createManualBooking(token: string, payload: ManualBookingPayload): Promise<ApiResult<BookingDTO>>;
  assignInterviewer(token: string, payload: AssignInterviewerPayload): Promise<ApiResult<BookingDTO>>;
  listAllWaitlists(token: string): Promise<ApiResult<WaitlistDTO[]>>;
  updateWaitlistStatus(token: string, payload: UpdateWaitlistStatusPayload): Promise<ApiResult<WaitlistDTO>>;
  listAllSwitchRequests(token: string): Promise<ApiResult<SlotSwitchRequestDTO[]>>;
  reviewSwitchRequest(token: string, payload: ReviewSwitchRequestPayload): Promise<ApiResult<SlotSwitchRequestDTO>>;

  // Phase 7 — Interviewer Portal
  listAssignedBookings(token: string): Promise<ApiResult<BookingDTO[]>>;
  markAttendance(token: string, payload: MarkAttendancePayload): Promise<ApiResult<BookingDTO>>;
  listEvaluations(token: string): Promise<ApiResult<EvaluationDTO[]>>;
  saveEvaluation(token: string, payload: SaveEvaluationPayload): Promise<ApiResult<EvaluationDTO>>;
  publishEvaluation(token: string, payload: PublishEvaluationPayload): Promise<ApiResult<EvaluationDTO>>;

  // Phase 8 — Technical Operations
  listChangeRequests(token: string): Promise<ApiResult<ChangeRequestDTO[]>>;
  createChangeRequest(token: string, payload: CreateChangeRequestPayload): Promise<ApiResult<ChangeRequestDTO>>;
  updateChangeRequest(token: string, payload: UpdateChangeRequestPayload): Promise<ApiResult<ChangeRequestDTO>>;
  listDemos(token: string): Promise<ApiResult<TechnicalDemoDTO[]>>;
  createDemo(token: string, payload: CreateDemoPayload): Promise<ApiResult<TechnicalDemoDTO>>;
  updateDemo(token: string, payload: UpdateDemoPayload): Promise<ApiResult<TechnicalDemoDTO>>;

  // Phase 9 — Integrations
  listNotifications(token: string): Promise<ApiResult<NotificationDTO[]>>;
  retryNotification(token: string, notificationId: string): Promise<ApiResult<NotificationDTO>>;
  processNotifications(token: string): Promise<ApiResult<{ sent: number; failed: number }>>;

  // Phase 10 — Reporting
  getReport(token: string, payload: ReportRangePayload): Promise<ApiResult<ReportDTO>>;
  exportReport(token: string, payload: ExportReportPayload): Promise<ApiResult<ExportDTO>>;
}
