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
  AssignInterviewerPayload,
  CancelBookingPayload,
  CreateBookingPayload,
  CreateChangeRequestPayload,
  CreateDemoPayload,
  CreateSwitchRequestPayload,
  ExportReportPayload,
  GenerateSaturdaySlotsPayload,
  InviteUserPayload,
  JoinWaitlistPayload,
  ListUsersFilters,
  ManualBookingPayload,
  MarkAttendancePayload,
  PublishEvaluationPayload,
  ReportRangePayload,
  RequestOtpPayload,
  RequestOtpResponse,
  RescheduleBookingPayload,
  ReviewSwitchRequestPayload,
  SaveEvaluationPayload,
  TransferOwnershipPayload,
  UpdateChangeRequestPayload,
  UpdateDemoPayload,
  UpdateSelfProfilePayload,
  UpdateSlotPayload,
  UpdateUserRolePayload,
  UpdateUserStatusPayload,
  UpdateWaitlistStatusPayload,
  VerifyOtpPayload,
} from '@/services/contract';

export class D1ApiAdapter implements ApiAdapter {
  readonly mode = 'd1' as const;
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '');
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
    const requestId = createRequestId();
    try {
      const opts: RequestInit = {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
      };
      if (body !== undefined) opts.body = JSON.stringify(body);

      const res = await fetch(`${this.baseUrl}${path}`, opts);
      const data = (await res.json()) as ApiResult<T>;
      if (data && typeof data.ok === 'boolean') return data;
      return { ok: false, requestId, error: { code: 'INTERNAL_ERROR', message: 'Unexpected server response.' } };
    } catch {
      return {
        ok: false,
        requestId,
        error: {
          code: 'INTEGRATION_FAILED',
          message: 'Network error communicating with the backend. Please check your connection.',
        },
      };
    }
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

  // ── Auth ──────────────────────────────────────────────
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

  // ── Users ─────────────────────────────────────────────
  listUsers(_token: string, filters?: ListUsersFilters) {
    return this.get<UserDTO[]>(
      '/api/users' + this.qs({ role: filters?.role, status: filters?.status, search: filters?.search }),
    );
  }
  inviteUser(_token: string, payload: InviteUserPayload) {
    return this.post<UserDTO>('/api/users/invite', payload);
  }
  updateUserRole(_token: string, payload: UpdateUserRolePayload) {
    return this.patch<UserDTO>(`/api/users/${payload.userId}/role`, payload);
  }
  updateUserStatus(_token: string, payload: UpdateUserStatusPayload) {
    return this.patch<UserDTO>(`/api/users/${payload.userId}/status`, payload);
  }
  transferOwnership(_token: string, payload: TransferOwnershipPayload) {
    return this.post<{ previousOwner: UserDTO; newOwner: UserDTO }>('/api/users/transfer-ownership', payload);
  }
  updateSelfProfile(_token: string, payload: UpdateSelfProfilePayload) {
    return this.patch<UserDTO>('/api/users/profile', payload);
  }
  listIdentityAudit(_token: string) {
    return this.get<AuditEventDTO[]>('/api/users/audit');
  }

  // ── Settings & Slots ──────────────────────────────────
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

  // ── Bookings ──────────────────────────────────────────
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

  // ── Candidate: results, waitlist, switch requests ─────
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

  // ── Admin ─────────────────────────────────────────────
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

  // ── Evaluations (Interviewer) ─────────────────────────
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

  // ── Ops ───────────────────────────────────────────────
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

  // ── Notifications ─────────────────────────────────────
  listNotifications(_token: string) {
    return this.get<NotificationDTO[]>('/api/notifications');
  }
  retryNotification(_token: string, notificationId: string) {
    return this.post<NotificationDTO>(`/api/notifications/${notificationId}/retry`);
  }
  processNotifications(_token: string) {
    return this.post<{ sent: number; failed: number }>('/api/notifications/process');
  }

  // ── Reports ───────────────────────────────────────────
  getReport(_token: string, payload: ReportRangePayload) {
    return this.post<ReportDTO>('/api/reports', payload);
  }
  exportReport(_token: string, payload: ExportReportPayload) {
    return this.post<ExportDTO>('/api/reports/export', payload);
  }
}
