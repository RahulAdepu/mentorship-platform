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
  SwitchRequestKind,
  TechnicalDemoDTO,
  UserDTO,
  UserStatus,
  WaitlistDTO,
  WaitlistStatus,
} from '@/types/domain';
import type { UpdateMyProfilePayload, UserProfileDTO } from '../../shared/profile';
import type { AuditSeverity } from '../../shared/audit-severity';
import type { MergeAccountsPayload, MergePreviewDTO, MergeResultDTO } from '../../shared/merge';
import type { BackupListDTO, BackupStartDTO } from '../../shared/backups';

export type { BackupListDTO, BackupRunDTO, BackupStartDTO, BackupSummaryDTO } from '../../shared/backups';

export type {
  MergeAccountsPayload,
  MergeBlockerDTO,
  MergeConflictDTO,
  MergeMoveDTO,
  MergePreviewDTO,
  MergeResultDTO,
  ProfileChoice,
  ProfileChoices,
  ProfileFieldDiffDTO,
  ProfileMergeField,
} from '../../shared/merge';
import type {
  AccessRequestPageDTO,
  AccessRequestDTO,
  AccessRequestStatus,
  AccessRequestStatusDTO,
  BulkDecisionResultDTO,
} from '../../shared/access-requests';

export type {
  AccessRequestDTO,
  AccessRequestPageDTO,
  AccessRequestSource,
  AccessRequestState,
  AccessRequestStatus,
  AccessRequestStatusDTO,
  BulkDecisionOutcome,
  BulkDecisionResultDTO,
} from '../../shared/access-requests';

export interface VerifyAccessCodePayload {
  email: string;
  code: string;
}

/** Access request form (docs/ACCESS_REQUESTS.md). The email comes from the verified-email proof cookie. */
export interface SubmitAccessRequestPayload {
  fullName: string;
  message: string;
  consent: boolean;
  /** Honeypot: always empty for people. */
  website: string;
  turnstileToken?: string;
}

export interface AccessRequestQuery {
  status?: AccessRequestStatus | 'ALL';
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface ApproveAccessRequestPayload {
  requestId: string;
  role: Role;
}

export interface DenyAccessRequestPayload {
  requestId: string;
  note: string;
  includeNote: boolean;
}

export interface BulkDecideAccessRequestsPayload {
  ids: string[];
  action: 'approve' | 'deny';
  role?: Role;
  note?: string;
  includeNote?: boolean;
}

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
  | 'USERNAME_REQUIRED'
  | 'CUTOFF_PASSED'
  | 'RATE_LIMITED'
  | 'BUSY_RETRY'
  | 'INTEGRATION_FAILED'
  | 'INTERNAL_ERROR';

export interface ApiError {
  code: ApiErrorCode;
  message: string;
  /** Extra data for some errors, e.g. a 409 from POST /api/users/merge carries a fresh preview. */
  details?: { preview?: MergePreviewDTO };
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

/** Users page: one page of users plus counts per role and status (GET /api/users/search). */
export type UserSort = 'newest' | 'oldest' | 'name' | 'email' | 'lastLogin';

export interface SearchUsersQuery {
  search?: string;
  role?: Role | 'ALL';
  status?: UserStatus | 'ALL';
  sort?: UserSort;
  /** 1-based. */
  page?: number;
  /** 1-100, default 25. */
  pageSize?: number;
  /** Include accounts merged into another one (hidden by default; docs/ACCOUNT_MERGE.md). */
  showMerged?: boolean;
}

export interface UserCountsDTO {
  total: number;
  byRole: Record<Role, number>;
  byStatus: Record<UserStatus, number>;
}

export interface UserPageDTO {
  items: UserDTO[];
  /** Users matching the filters (all pages). */
  total: number;
  page: number;
  pageSize: number;
  /** All users, unfiltered. */
  counts: UserCountsDTO;
}

/** An invite to an address that is already a pending invite re-sends it: inviteResent is true. */
export type InviteUserResultDTO = UserDTO & { inviteResent?: boolean };

export interface BulkInvitePayload {
  role: Role;
  invites: Array<{ fullName: string; email: string }>;
}

export type BulkInviteOutcome = 'INVITED' | 'RESENT' | 'EXISTS' | 'INVALID';

export interface BulkInviteResultDTO {
  results: Array<{ email: string; fullName: string; outcome: BulkInviteOutcome; message?: string; userId?: string }>;
  invited: number;
  resent: number;
  failed: number;
}

/** Admin edit of another user's name and/or email (omitted fields are unchanged). */
export interface UpdateUserDetailsPayload {
  userId: string;
  fullName?: string;
  email?: string;
}

export interface UserStatusChangeDTO extends UserDTO {
  /** Confirmed bookings still ahead for this person (kept when suspending). */
  upcomingBookings?: number;
  sessionsRevoked?: number;
}

/** Filters for the audit log; every field optional. Dates are UTC days (YYYY-MM-DD), inclusive. */
export interface AuditQuery {
  severity?: AuditSeverity[];
  /** Exact action, or a prefix ending in '.' (e.g. 'users.'); a comma list matches any of them. */
  action?: string;
  actorId?: string;
  entityType?: string;
  from?: string;
  to?: string;
  limit?: number;
  cursor?: string | null;
}

export interface AuditPageDTO {
  items: AuditEventDTO[];
  /** Pass back as `cursor` for the next (older) page; null on the last page. */
  nextCursor: string | null;
}

export interface UserAuditEntryDTO extends AuditEventDTO {
  diff: Record<string, unknown>;
}

export interface UserDetailDTO {
  user: UserDTO;
  profile: UserProfileDTO;
  stats: { bookingsTotal: number; upcomingBookings: number; evaluations: number };
  audit: UserAuditEntryDTO[];
  /** Extra sign-in addresses (old emails of accounts merged into this one). */
  aliases?: string[];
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

/** The browser's zone, sent on sign-in / session load (PATCH /api/me/timezone). */
export interface SyncTimezonePayload {
  timezone: string;
}

/** applied is false when the stored zone was kept (a manual choice, or already the same zone). */
export interface TimezoneSyncDTO {
  user: UserDTO;
  applied: boolean;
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
  /**
   * Move/resize the slot (only while nobody has booked it): new start as minutes after midnight IST on the
   * slot's own day, and/or a new length in minutes. Send these on their own, not with status/capacity.
   * Rules: shared/slot-edit.ts, docs/SLOT_EDITING.md.
   */
  startMinuteIst?: number;
  durationMin?: number;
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
  /** 'SWAP' asks the candidate holding the target slot; default 'ADMIN' (docs/SLOT_SWAPS.md). */
  kind?: SwitchRequestKind;
}

export interface RespondSwapPayload {
  switchRequestId: string;
  decision: 'ACCEPT' | 'DECLINE';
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
  /** Approve into this free slot instead of the one the candidate asked for (docs/SLOT_SWAPS.md). */
  targetSlotId?: string;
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

  // Access requests: public side (the verified email lives in an HttpOnly proof cookie) ...
  getAccessRequestStatus(): Promise<ApiResult<AccessRequestStatusDTO>>;
  requestAccessCode(payload: RequestOtpPayload): Promise<ApiResult<RequestOtpResponse>>;
  verifyAccessCode(payload: VerifyAccessCodePayload): Promise<ApiResult<AccessRequestStatusDTO>>;
  submitAccessRequest(payload: SubmitAccessRequestPayload): Promise<ApiResult<AccessRequestStatusDTO>>;
  // ... and admin review (Founder / Co-Founder)
  listAccessRequests(token: string, query: AccessRequestQuery): Promise<ApiResult<AccessRequestPageDTO>>;
  getAccessRequestSummary(token: string): Promise<ApiResult<{ pending: number }>>;
  approveAccessRequest(token: string, payload: ApproveAccessRequestPayload): Promise<ApiResult<AccessRequestDTO>>;
  denyAccessRequest(token: string, payload: DenyAccessRequestPayload): Promise<ApiResult<AccessRequestDTO>>;
  bulkDecideAccessRequests(
    token: string,
    payload: BulkDecideAccessRequestsPayload,
  ): Promise<ApiResult<BulkDecisionResultDTO>>;

  // Phase 2 â€” Identity & RBAC
  listUsers(token: string, filters?: ListUsersFilters): Promise<ApiResult<UserDTO[]>>;
  searchUsers(token: string, query: SearchUsersQuery): Promise<ApiResult<UserPageDTO>>;
  inviteUser(token: string, payload: InviteUserPayload): Promise<ApiResult<InviteUserResultDTO>>;
  bulkInviteUsers(token: string, payload: BulkInvitePayload): Promise<ApiResult<BulkInviteResultDTO>>;
  resendInvite(token: string, userId: string): Promise<ApiResult<InviteUserResultDTO>>;
  /** Removes a pending invite (never an account with history). */
  revokeInvite(token: string, userId: string): Promise<ApiResult<{ id: string; removed: true }>>;
  /** Founder only: remove a username; the person chooses a new one before booking (docs/USERNAMES.md). */
  clearUsername(token: string, userId: string): Promise<ApiResult<UserDTO>>;
  updateUserDetails(token: string, payload: UpdateUserDetailsPayload): Promise<ApiResult<UserDTO>>;
  getUserDetail(token: string, userId: string): Promise<ApiResult<UserDetailDTO>>;
  updateUserRole(token: string, payload: UpdateUserRolePayload): Promise<ApiResult<UserDTO>>;
  updateUserStatus(token: string, payload: UpdateUserStatusPayload): Promise<ApiResult<UserStatusChangeDTO>>;
  transferOwnership(
    token: string,
    payload: TransferOwnershipPayload,
  ): Promise<ApiResult<{ previousOwner: UserDTO; newOwner: UserDTO }>>;
  updateSelfProfile(token: string, payload: UpdateSelfProfilePayload): Promise<ApiResult<UserDTO>>;
  /** Adopt the browser's zone unless the user chose one in My Profile (timezoneSource 'manual'). */
  syncTimezone(token: string, payload: SyncTimezonePayload): Promise<ApiResult<TimezoneSyncDTO>>;
  /** Choose or change the name other candidates see (PUT /api/me/username, docs/USERNAMES.md). */
  setUsername(token: string, username: string): Promise<ApiResult<UserDTO>>;
  /** Six username ideas, none taken (GET /api/me/username/suggestions, docs/USERNAMES.md). */
  suggestUsernames(token: string): Promise<ApiResult<{ suggestions: string[] }>>;
  listIdentityAudit(token: string): Promise<ApiResult<AuditEventDTO[]>>;
  /** Filtered, paged audit log (GET /api/users/audit with query parameters). */
  searchAudit(token: string, query: AuditQuery): Promise<ApiResult<AuditPageDTO>>;

  // Account merge (docs/ACCOUNT_MERGE.md): Founder only
  previewAccountMerge(token: string, keepId: string, removeId: string): Promise<ApiResult<MergePreviewDTO>>;
  mergeAccounts(token: string, payload: MergeAccountsPayload): Promise<ApiResult<MergeResultDTO>>;

  // My Profile (self-service details / skills)
  getMyProfile(token: string): Promise<ApiResult<UserProfileDTO>>;
  updateMyProfile(token: string, payload: UpdateMyProfilePayload): Promise<ApiResult<UserProfileDTO>>;
  /** Read-only: admins any user, interviewers assigned candidates, candidates only themselves. */
  getUserProfile(token: string, userId: string): Promise<ApiResult<UserProfileDTO>>;

  // Phase 4 â€” Interview Booking & Schedule Controls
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

  // Phase 5 â€” Candidate Portal (published results, waitlist, slot-switch requests)
  listMyPublishedResults(token: string): Promise<ApiResult<PublishedEvaluationDTO[]>>;
  listMyWaitlists(token: string): Promise<ApiResult<WaitlistDTO[]>>;
  joinWaitlist(token: string, payload: JoinWaitlistPayload): Promise<ApiResult<WaitlistDTO>>;
  leaveWaitlist(token: string, waitlistId: string): Promise<ApiResult<WaitlistDTO>>;
  listMySwitchRequests(token: string): Promise<ApiResult<SlotSwitchRequestDTO[]>>;
  createSwitchRequest(token: string, payload: CreateSwitchRequestPayload): Promise<ApiResult<SlotSwitchRequestDTO>>;
  cancelSwitchRequest(token: string, requestId: string): Promise<ApiResult<SlotSwitchRequestDTO>>;
  listIncomingSwapRequests(token: string): Promise<ApiResult<SlotSwitchRequestDTO[]>>;
  respondToSwapRequest(token: string, payload: RespondSwapPayload): Promise<ApiResult<SlotSwitchRequestDTO>>;

  // Phase 6 â€” Admin Portal controls
  createManualBooking(token: string, payload: ManualBookingPayload): Promise<ApiResult<BookingDTO>>;
  assignInterviewer(token: string, payload: AssignInterviewerPayload): Promise<ApiResult<BookingDTO>>;
  listAllWaitlists(token: string): Promise<ApiResult<WaitlistDTO[]>>;
  updateWaitlistStatus(token: string, payload: UpdateWaitlistStatusPayload): Promise<ApiResult<WaitlistDTO>>;
  listAllSwitchRequests(token: string): Promise<ApiResult<SlotSwitchRequestDTO[]>>;
  reviewSwitchRequest(token: string, payload: ReviewSwitchRequestPayload): Promise<ApiResult<SlotSwitchRequestDTO>>;

  // Phase 7 â€” Interviewer Portal
  listAssignedBookings(token: string): Promise<ApiResult<BookingDTO[]>>;
  markAttendance(token: string, payload: MarkAttendancePayload): Promise<ApiResult<BookingDTO>>;
  listEvaluations(token: string): Promise<ApiResult<EvaluationDTO[]>>;
  saveEvaluation(token: string, payload: SaveEvaluationPayload): Promise<ApiResult<EvaluationDTO>>;
  publishEvaluation(token: string, payload: PublishEvaluationPayload): Promise<ApiResult<EvaluationDTO>>;

  // Phase 8 â€” Technical Operations
  listChangeRequests(token: string): Promise<ApiResult<ChangeRequestDTO[]>>;
  createChangeRequest(token: string, payload: CreateChangeRequestPayload): Promise<ApiResult<ChangeRequestDTO>>;
  updateChangeRequest(token: string, payload: UpdateChangeRequestPayload): Promise<ApiResult<ChangeRequestDTO>>;
  listDemos(token: string): Promise<ApiResult<TechnicalDemoDTO[]>>;
  createDemo(token: string, payload: CreateDemoPayload): Promise<ApiResult<TechnicalDemoDTO>>;
  updateDemo(token: string, payload: UpdateDemoPayload): Promise<ApiResult<TechnicalDemoDTO>>;

  // Phase 9 â€” Integrations
  listNotifications(token: string): Promise<ApiResult<NotificationDTO[]>>;
  retryNotification(token: string, notificationId: string): Promise<ApiResult<NotificationDTO>>;
  processNotifications(token: string): Promise<ApiResult<{ sent: number; failed: number }>>;

  // Database backups (docs/BACKUPS.md): admins list, the Founder starts one
  listBackups(token: string): Promise<ApiResult<BackupListDTO>>;
  runBackup(token: string): Promise<ApiResult<BackupStartDTO>>;

  // Phase 10 â€” Reporting
  getReport(token: string, payload: ReportRangePayload): Promise<ApiResult<ReportDTO>>;
  exportReport(token: string, payload: ExportReportPayload): Promise<ApiResult<ExportDTO>>;
}
