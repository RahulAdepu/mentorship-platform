import { createRequestId } from '@/lib/validators';
import type {
  AuditEventDTO,
  BookingDTO,
  ChangeRequestDTO,
  EvaluationDTO,
  ExportDTO,
  HealthDTO,
  NotificationDTO,
  PlatformSettings,
  PublishedEvaluationDTO,
  ReportDTO,
  SessionDTO,
  SlotDTO,
  SlotSwitchRequestDTO,
  TechnicalDemoDTO,
  UserDTO,
  WaitlistDTO,
} from '@/types/domain';
import type {
  ApiAdapter,
  ApiResult,
  AuditPageDTO,
  AuditQuery,
  AssignInterviewerPayload,
  CancelBookingPayload,
  CreateBookingPayload,
  CreateChangeRequestPayload,
  CreateDemoPayload,
  CreateSwitchRequestPayload,
  ExportReportPayload,
  GenerateSaturdaySlotsPayload,
  BulkInvitePayload,
  BulkInviteResultDTO,
  InviteUserPayload,
  InviteUserResultDTO,
  SearchUsersQuery,
  UpdateUserDetailsPayload,
  UserDetailDTO,
  UserPageDTO,
  UserStatusChangeDTO,
  JoinWaitlistPayload,
  ListUsersFilters,
  ManualBookingPayload,
  MarkAttendancePayload,
  PublishEvaluationPayload,
  ReportRangePayload,
  RequestOtpPayload,
  RequestOtpResponse,
  RescheduleBookingPayload,
  RespondSwapPayload,
  ReviewSwitchRequestPayload,
  SaveEvaluationPayload,
  TransferOwnershipPayload,
  UpdateChangeRequestPayload,
  UpdateDemoPayload,
  UpdateSelfProfilePayload,
  SyncTimezonePayload,
  TimezoneSyncDTO,
  UpdateMyProfilePayload,
  UpdateSlotPayload,
  UpdateUserRolePayload,
  UpdateUserStatusPayload,
  UpdateWaitlistStatusPayload,
  UserProfileDTO,
  VerifyOtpPayload,
  AccessRequestDTO,
  AccessRequestPageDTO,
  AccessRequestQuery,
  AccessRequestStatusDTO,
  ApproveAccessRequestPayload,
  BulkDecideAccessRequestsPayload,
  BulkDecisionResultDTO,
  DenyAccessRequestPayload,
  SubmitAccessRequestPayload,
  VerifyAccessCodePayload,
} from '@/services/contract';
import type { MergeAccountsPayload, MergePreviewDTO, MergeResultDTO } from '../../../shared/merge';
import type { BackupListDTO, BackupStartDTO } from '../../../shared/backups';

let warnedInvalidBaseUrl = false;

/**
 * Returns VITE_API_URL only when it is an absolute http(s) URL (without a trailing slash).
 * Anything else â€” empty, or junk such as the literal "unset" â€” means same origin (''), where
 * Vercel rewrites /api, /auth and /health to the Worker. Invalid values are warned about once.
 */
export function resolveApiBaseUrl(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href.replace(/\/+$/, '');
  } catch {
    // Not an absolute URL; fall through to same origin.
  }
  if (!warnedInvalidBaseUrl) {
    warnedInvalidBaseUrl = true;
    console.warn(`Ignoring invalid VITE_API_URL ${JSON.stringify(value)}; using same-origin API paths instead.`);
  }
  return '';
}

export class D1ApiAdapter implements ApiAdapter {
  readonly mode = 'd1' as const;
  private readonly baseUrl: string;

  constructor(baseUrl: unknown) {
    this.baseUrl = resolveApiBaseUrl(baseUrl);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
    const requestId = createRequestId();
    const opts: RequestInit = {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
    };
    if (body !== undefined) opts.body = JSON.stringify(body);

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, opts);
    } catch {
      // Only a failed fetch (offline, DNS, CORS, aborted) is a network error.
      return {
        ok: false,
        requestId,
        error: {
          code: 'INTEGRATION_FAILED',
          message: 'Network error communicating with the backend. Please check your connection.',
        },
      };
    }

    const unexpected: ApiResult<T> = {
      ok: false,
      requestId,
      error: { code: 'INTERNAL_ERROR', message: `Unexpected server response (${res.status}).` },
    };
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      return unexpected; // e.g. an HTML error page from the proxy
    }
    if (data && typeof (data as { ok?: unknown }).ok === 'boolean') return data as ApiResult<T>;
    return unexpected;
  }

  private get<T>(path: string) {
    return this.request<T>('GET', path);
  }
  private post<T>(path: string, body?: unknown) {
    return this.request<T>('POST', path, body);
  }
  private patch<T>(path: string, body?: unknown) {
    return this.request<T>('PATCH', path, body);
  }
  private put<T>(path: string, body?: unknown) {
    return this.request<T>('PUT', path, body);
  }
  private del<T>(path: string, body?: unknown) {
    return this.request<T>('DELETE', path, body);
  }

  private qs(params: Record<string, string | undefined | null>): string {
    const entries = Object.entries(params).filter(([, v]) => v != null && v !== '' && v !== 'ALL') as [
      string,
      string,
    ][];
    if (!entries.length) return '';
    return '?' + new URLSearchParams(entries).toString();
  }

  // â”€â”€ Auth â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  health() {
    return this.get<HealthDTO>('/health');
  }
  requestOtp(payload: RequestOtpPayload) {
    return this.post<RequestOtpResponse>('/auth/request-otp', payload);
  }
  verifyOtp(payload: VerifyOtpPayload) {
    return this.post<SessionDTO>('/auth/verify-otp', payload);
  }
  getSession(_token: string) {
    return this.get<UserDTO>('/auth/session');
  }
  logout(_token: string) {
    return this.post<{ revoked: boolean }>('/auth/logout');
  }

  // Access requests (the proof cookie is HttpOnly on Path=/auth; same origin via the proxy)
  getAccessRequestStatus() {
    return this.get<AccessRequestStatusDTO>('/auth/access-request/status');
  }
  requestAccessCode(payload: RequestOtpPayload) {
    return this.post<RequestOtpResponse>('/auth/access-request/code', payload);
  }
  verifyAccessCode(payload: VerifyAccessCodePayload) {
    return this.post<AccessRequestStatusDTO>('/auth/access-request/verify', payload);
  }
  submitAccessRequest(payload: SubmitAccessRequestPayload) {
    return this.post<AccessRequestStatusDTO>('/auth/access-request', payload);
  }
  listAccessRequests(_token: string, query: AccessRequestQuery) {
    return this.get<AccessRequestPageDTO>(
      '/api/access-requests' +
        this.qs({
          status: query.status === 'ALL' ? 'ALL' : query.status,
          search: query.search?.trim(),
          page: query.page ? String(query.page) : undefined,
          pageSize: query.pageSize ? String(query.pageSize) : undefined,
        }),
    );
  }
  getAccessRequestSummary(_token: string) {
    return this.get<{ pending: number }>('/api/access-requests/summary');
  }
  approveAccessRequest(_token: string, { requestId, role }: ApproveAccessRequestPayload) {
    return this.post<AccessRequestDTO>(`/api/access-requests/${encodeURIComponent(requestId)}/approve`, { role });
  }
  denyAccessRequest(_token: string, { requestId, note, includeNote }: DenyAccessRequestPayload) {
    return this.post<AccessRequestDTO>(`/api/access-requests/${encodeURIComponent(requestId)}/deny`, {
      note,
      includeNote,
    });
  }
  bulkDecideAccessRequests(_token: string, payload: BulkDecideAccessRequestsPayload) {
    return this.post<BulkDecisionResultDTO>('/api/access-requests/bulk', payload);
  }

  // â”€â”€ Users â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  listUsers(_token: string, filters?: ListUsersFilters) {
    return this.get<UserDTO[]>(
      '/api/users' + this.qs({ role: filters?.role, status: filters?.status, search: filters?.search }),
    );
  }
  searchUsers(_token: string, query: SearchUsersQuery) {
    return this.get<UserPageDTO>(
      '/api/users/search' +
        this.qs({
          search: query.search?.trim(),
          role: query.role,
          status: query.status,
          sort: query.sort,
          showMerged: query.showMerged ? '1' : undefined,
          page: query.page ? String(query.page) : undefined,
          pageSize: query.pageSize ? String(query.pageSize) : undefined,
        }),
    );
  }
  inviteUser(_token: string, payload: InviteUserPayload) {
    return this.post<InviteUserResultDTO>('/api/users/invite', payload);
  }
  bulkInviteUsers(_token: string, payload: BulkInvitePayload) {
    return this.post<BulkInviteResultDTO>('/api/users/invite/bulk', payload);
  }
  resendInvite(_token: string, userId: string) {
    return this.post<InviteUserResultDTO>(`/api/users/${encodeURIComponent(userId)}/resend-invite`);
  }
  revokeInvite(_token: string, userId: string) {
    return this.del<{ id: string; removed: true }>(`/api/users/${encodeURIComponent(userId)}`);
  }
  clearUsername(_token: string, userId: string) {
    return this.post<UserDTO>(`/api/users/${encodeURIComponent(userId)}/clear-username`);
  }
  updateUserDetails(_token: string, { userId, ...patch }: UpdateUserDetailsPayload) {
    return this.patch<UserDTO>(`/api/users/${encodeURIComponent(userId)}/details`, patch);
  }
  getUserDetail(_token: string, userId: string) {
    return this.get<UserDetailDTO>(`/api/users/${encodeURIComponent(userId)}/detail`);
  }
  previewAccountMerge(_token: string, keepId: string, removeId: string) {
    return this.get<MergePreviewDTO>(`/api/users/merge/preview${this.qs({ keep: keepId, remove: removeId })}`);
  }
  mergeAccounts(_token: string, payload: MergeAccountsPayload) {
    return this.post<MergeResultDTO>('/api/users/merge', payload);
  }
  updateUserRole(_token: string, payload: UpdateUserRolePayload) {
    return this.patch<UserDTO>(`/api/users/${payload.userId}/role`, payload);
  }
  updateUserStatus(_token: string, payload: UpdateUserStatusPayload) {
    return this.patch<UserStatusChangeDTO>(`/api/users/${payload.userId}/status`, payload);
  }
  transferOwnership(_token: string, payload: TransferOwnershipPayload) {
    return this.post<{ previousOwner: UserDTO; newOwner: UserDTO }>('/api/users/transfer-ownership', payload);
  }
  updateSelfProfile(_token: string, payload: UpdateSelfProfilePayload) {
    return this.patch<UserDTO>('/api/users/profile', payload);
  }
  syncTimezone(_token: string, payload: SyncTimezonePayload) {
    return this.patch<TimezoneSyncDTO>('/api/me/timezone', payload);
  }
  setUsername(_token: string, username: string) {
    return this.put<UserDTO>('/api/me/username', { username });
  }
  suggestUsernames(_token: string) {
    return this.get<{ suggestions: string[] }>('/api/me/username/suggestions');
  }
  listIdentityAudit(_token: string) {
    return this.get<AuditEventDTO[]>('/api/users/audit');
  }
  async searchAudit(_token: string, query: AuditQuery): Promise<ApiResult<AuditPageDTO>> {
    // `data` is the array; the envelope carries nextCursor (api/src/services/audit-query.ts).
    const res = await this.get<AuditEventDTO[]>(
      '/api/users/audit' +
        this.qs({
          severity: query.severity?.length ? query.severity.join(',') : undefined,
          action: query.action?.trim(),
          actorId: query.actorId,
          entityType: query.entityType,
          from: query.from,
          to: query.to,
          limit: query.limit ? String(query.limit) : undefined,
          cursor: query.cursor,
        }),
    );
    if (!res.ok) return res;
    const nextCursor = (res as { nextCursor?: string | null }).nextCursor ?? null;
    return { ok: true, requestId: res.requestId, data: { items: res.data, nextCursor } };
  }

  // â”€â”€ My Profile â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  getMyProfile(_token: string) {
    return this.get<UserProfileDTO>('/api/me/profile');
  }
  updateMyProfile(_token: string, payload: UpdateMyProfilePayload) {
    return this.put<UserProfileDTO>('/api/me/profile', payload);
  }
  getUserProfile(_token: string, userId: string) {
    return this.get<UserProfileDTO>(`/api/users/${encodeURIComponent(userId)}/profile`);
  }

  // â”€â”€ Settings & Slots â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  getSettings(_token: string) {
    return this.get<PlatformSettings>('/api/settings');
  }
  updateSettings(_token: string, patch: Partial<PlatformSettings>) {
    return this.patch<PlatformSettings>('/api/settings', patch);
  }
  listSlots(_token: string, dateIst?: string) {
    return this.get<SlotDTO[]>('/api/slots' + this.qs({ dateIst }));
  }
  generateSaturdaySlots(_token: string, payload: GenerateSaturdaySlotsPayload) {
    return this.post<SlotDTO[]>('/api/slots/generate', payload);
  }
  updateSlot(_token: string, payload: UpdateSlotPayload) {
    return this.patch<SlotDTO>(`/api/slots/${payload.slotId}`, payload);
  }

  // â”€â”€ Bookings â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  createBooking(_token: string, payload: CreateBookingPayload) {
    return this.post<BookingDTO>('/api/bookings', payload);
  }
  cancelBooking(_token: string, payload: CancelBookingPayload) {
    return this.del<BookingDTO>(`/api/bookings/${payload.bookingId}`, { reason: payload.reason });
  }
  rescheduleBooking(_token: string, payload: RescheduleBookingPayload) {
    return this.post<BookingDTO>(`/api/bookings/${payload.bookingId}/reschedule`, payload);
  }
  listMyBookings(_token: string) {
    return this.get<BookingDTO[]>('/api/bookings/mine');
  }
  listAllBookings(_token: string, dateIst?: string) {
    return this.get<BookingDTO[]>('/api/bookings' + this.qs({ dateIst }));
  }

  // â”€â”€ Candidate: results, waitlist, switch requests â”€â”€â”€â”€â”€
  listMyPublishedResults(_token: string) {
    return this.get<PublishedEvaluationDTO[]>('/api/bookings/results');
  }
  listMyWaitlists(_token: string) {
    return this.get<WaitlistDTO[]>('/api/bookings/waitlist');
  }
  joinWaitlist(_token: string, payload: JoinWaitlistPayload) {
    return this.post<WaitlistDTO>('/api/bookings/waitlist', payload);
  }
  leaveWaitlist(_token: string, waitlistId: string) {
    return this.del<WaitlistDTO>(`/api/bookings/waitlist/${waitlistId}`);
  }
  listMySwitchRequests(_token: string) {
    return this.get<SlotSwitchRequestDTO[]>('/api/bookings/switch-requests');
  }
  createSwitchRequest(_token: string, payload: CreateSwitchRequestPayload) {
    return this.post<SlotSwitchRequestDTO>('/api/bookings/switch-requests', payload);
  }
  cancelSwitchRequest(_token: string, requestId: string) {
    return this.del<SlotSwitchRequestDTO>(`/api/bookings/switch-requests/${requestId}`);
  }
  listIncomingSwapRequests(_token: string) {
    return this.get<SlotSwitchRequestDTO[]>('/api/bookings/switch-requests/incoming');
  }
  respondToSwapRequest(_token: string, { switchRequestId, decision }: RespondSwapPayload) {
    return this.post<SlotSwitchRequestDTO>(`/api/bookings/switch-requests/${switchRequestId}/respond`, { decision });
  }

  // â”€â”€ Admin â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  createManualBooking(_token: string, payload: ManualBookingPayload) {
    return this.post<BookingDTO>('/api/admin/bookings', payload);
  }
  assignInterviewer(_token: string, payload: AssignInterviewerPayload) {
    return this.post<BookingDTO>(`/api/admin/bookings/${payload.bookingId}/assign`, payload);
  }
  listAllWaitlists(_token: string) {
    return this.get<WaitlistDTO[]>('/api/admin/waitlists');
  }
  updateWaitlistStatus(_token: string, payload: UpdateWaitlistStatusPayload) {
    return this.patch<WaitlistDTO>(`/api/admin/waitlists/${payload.waitlistId}`, payload);
  }
  listAllSwitchRequests(_token: string) {
    return this.get<SlotSwitchRequestDTO[]>('/api/admin/switch-requests');
  }
  reviewSwitchRequest(_token: string, payload: ReviewSwitchRequestPayload) {
    return this.post<SlotSwitchRequestDTO>(`/api/admin/switch-requests/${payload.switchRequestId}/review`, payload);
  }

  // â”€â”€ Evaluations (Interviewer) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  listAssignedBookings(_token: string) {
    return this.get<BookingDTO[]>('/api/evaluations/assigned');
  }
  markAttendance(_token: string, payload: MarkAttendancePayload) {
    return this.post<BookingDTO>('/api/evaluations/attendance', payload);
  }
  listEvaluations(_token: string) {
    return this.get<EvaluationDTO[]>('/api/evaluations');
  }
  saveEvaluation(_token: string, payload: SaveEvaluationPayload) {
    return this.post<EvaluationDTO>('/api/evaluations', payload);
  }
  publishEvaluation(_token: string, payload: PublishEvaluationPayload) {
    return this.post<EvaluationDTO>(`/api/evaluations/${payload.evaluationId}/publish`, payload);
  }

  // â”€â”€ Ops â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  listChangeRequests(_token: string) {
    return this.get<ChangeRequestDTO[]>('/api/ops/change-requests');
  }
  createChangeRequest(_token: string, payload: CreateChangeRequestPayload) {
    return this.post<ChangeRequestDTO>('/api/ops/change-requests', payload);
  }
  updateChangeRequest(_token: string, payload: UpdateChangeRequestPayload) {
    return this.patch<ChangeRequestDTO>(`/api/ops/change-requests/${payload.changeRequestId}`, payload);
  }
  listDemos(_token: string) {
    return this.get<TechnicalDemoDTO[]>('/api/ops/demos');
  }
  createDemo(_token: string, payload: CreateDemoPayload) {
    return this.post<TechnicalDemoDTO>('/api/ops/demos', payload);
  }
  updateDemo(_token: string, payload: UpdateDemoPayload) {
    return this.patch<TechnicalDemoDTO>(`/api/ops/demos/${payload.demoId}`, payload);
  }

  // â”€â”€ Notifications â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  listNotifications(_token: string) {
    return this.get<NotificationDTO[]>('/api/notifications');
  }
  retryNotification(_token: string, notificationId: string) {
    return this.post<NotificationDTO>(`/api/notifications/${notificationId}/retry`);
  }
  processNotifications(_token: string) {
    return this.post<{ sent: number; failed: number }>('/api/notifications/process');
  }

  // Backups (docs/BACKUPS.md)
  listBackups(_token: string) {
    return this.get<BackupListDTO>('/api/ops/backups');
  }
  runBackup(_token: string) {
    return this.post<BackupStartDTO>('/api/ops/backups');
  }

  // â”€â”€ Reports â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  getReport(_token: string, payload: ReportRangePayload) {
    return this.post<ReportDTO>('/api/reports', payload);
  }
  exportReport(_token: string, payload: ExportReportPayload) {
    return this.post<ExportDTO>('/api/reports/export', payload);
  }
}
