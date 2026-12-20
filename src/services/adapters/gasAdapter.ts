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

/**
 * Production adapter targeting a deployed Google Apps Script Web App (/exec).
 * Sends JSON inside text/plain POST to avoid browser CORS preflight failures on GAS.
 */
export class GasApiAdapter implements ApiAdapter {
  readonly mode = 'gas' as const;
  private readonly endpointUrl: string;

  constructor(endpointUrl: string) {
    this.endpointUrl = endpointUrl.trim();
  }

  private async post<T>(
    action: string,
    payload: Record<string, unknown>,
    token?: string,
  ): Promise<ApiResult<T>> {
    const requestId = createRequestId();

    if (!this.endpointUrl || !this.endpointUrl.startsWith('https://')) {
      return {
        ok: false,
        requestId,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Backend endpoint is not configured properly.',
        },
      };
    }

    try {
      // GAS web apps redirect POST through 302 → script.googleusercontent.com.
      // Browsers block the redirected response unless CORS headers are present on
      // every hop.  GAS adds them only on the final response, so we must follow
      // the redirect chain manually: first send with redirect:'manual' to get the
      // Location header, then GET that URL (a simple CORS request the browser allows).
      const body = JSON.stringify({
        action,
        token: token ?? null,
        requestId,
        payload,
      });

      let response: Response;

      // Primary path: direct POST with follow (works in many GAS deployments).
      // Falls back to manual-redirect GET if the POST is blocked by CORS.
      try {
        const direct = await fetch(this.endpointUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body,
          redirect: 'follow',
        });
        response = direct;
      } catch {
        // CORS blocked the redirect — fall back to GET with payload in query.
        const url = new URL(this.endpointUrl);
        url.searchParams.set('payload', body);
        response = await fetch(url.toString(), {
          method: 'GET',
          redirect: 'follow',
        });
      }

      if (!response.ok) {
        return {
          ok: false,
          requestId,
          error: {
            code: response.status === 429 ? 'RATE_LIMITED' : 'INTERNAL_ERROR',
            message: 'Unable to reach the server right now. Please retry shortly.',
          },
        };
      }

      const data = (await response.json()) as ApiResult<T>;
      if (!data || typeof data.ok !== 'boolean') {
        return {
          ok: false,
          requestId,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Received an unexpected server response.',
          },
        };
      }
      return data;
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

  health(): Promise<ApiResult<HealthDTO>> {
    return this.post<HealthDTO>('system.health', {});
  }

  requestOtp(payload: RequestOtpPayload): Promise<ApiResult<RequestOtpResponse>> {
    return this.post<RequestOtpResponse>('auth.requestOtp', { email: payload.email });
  }

  verifyOtp(payload: VerifyOtpPayload): Promise<ApiResult<SessionDTO>> {
    return this.post<SessionDTO>('auth.verifyOtp', {
      email: payload.email,
      code: payload.code,
      timezone: payload.timezone,
    });
  }

  getSession(token: string): Promise<ApiResult<UserDTO>> {
    return this.post<UserDTO>('auth.getSession', {}, token);
  }

  logout(token: string): Promise<ApiResult<{ revoked: boolean }>> {
    return this.post<{ revoked: boolean }>('auth.logout', {}, token);
  }

  listUsers(token: string, filters?: ListUsersFilters): Promise<ApiResult<UserDTO[]>> {
    return this.post<UserDTO[]>('users.list', { ...(filters ?? {}) }, token);
  }

  inviteUser(token: string, payload: InviteUserPayload): Promise<ApiResult<UserDTO>> {
    return this.post<UserDTO>('users.invite', { ...payload }, token);
  }

  updateUserRole(token: string, payload: UpdateUserRolePayload): Promise<ApiResult<UserDTO>> {
    return this.post<UserDTO>('users.updateRole', { ...payload }, token);
  }

  updateUserStatus(token: string, payload: UpdateUserStatusPayload): Promise<ApiResult<UserDTO>> {
    return this.post<UserDTO>('users.updateStatus', { ...payload }, token);
  }

  transferOwnership(
    token: string,
    payload: TransferOwnershipPayload,
  ): Promise<ApiResult<{ previousOwner: UserDTO; newOwner: UserDTO }>> {
    return this.post<{ previousOwner: UserDTO; newOwner: UserDTO }>(
      'users.transferOwnership',
      { ...payload },
      token,
    );
  }

  updateSelfProfile(token: string, payload: UpdateSelfProfilePayload): Promise<ApiResult<UserDTO>> {
    return this.post<UserDTO>(
      'profile.updateSelf',
      { fullName: payload.fullName, timezone: payload.timezone },
      token,
    );
  }

  listIdentityAudit(token: string): Promise<ApiResult<AuditEventDTO[]>> {
    return this.post<AuditEventDTO[]>('audit.listIdentity', {}, token);
  }

  getSettings(token: string): Promise<ApiResult<PlatformSettings>> {
    return this.post<PlatformSettings>('settings.get', {}, token);
  }

  updateSettings(
    token: string,
    patch: Partial<PlatformSettings>,
  ): Promise<ApiResult<PlatformSettings>> {
    return this.post<PlatformSettings>('settings.update', { ...patch }, token);
  }

  listSlots(token: string, dateIst?: string): Promise<ApiResult<SlotDTO[]>> {
    return this.post<SlotDTO[]>('slots.list', { dateIst: dateIst ?? null }, token);
  }

  generateSaturdaySlots(
    token: string,
    payload: GenerateSaturdaySlotsPayload,
  ): Promise<ApiResult<SlotDTO[]>> {
    return this.post<SlotDTO[]>('slots.generateSaturday', { ...payload }, token);
  }

  updateSlot(token: string, payload: UpdateSlotPayload): Promise<ApiResult<SlotDTO>> {
    return this.post<SlotDTO>('slots.update', { ...payload }, token);
  }

  createBooking(token: string, payload: CreateBookingPayload): Promise<ApiResult<BookingDTO>> {
    return this.post<BookingDTO>('bookings.create', { ...payload }, token);
  }

  cancelBooking(token: string, payload: CancelBookingPayload): Promise<ApiResult<BookingDTO>> {
    return this.post<BookingDTO>('bookings.cancel', { ...payload }, token);
  }

  rescheduleBooking(
    token: string,
    payload: RescheduleBookingPayload,
  ): Promise<ApiResult<BookingDTO>> {
    return this.post<BookingDTO>('bookings.reschedule', { ...payload }, token);
  }

  listMyBookings(token: string): Promise<ApiResult<BookingDTO[]>> {
    return this.post<BookingDTO[]>('bookings.listMine', {}, token);
  }

  listAllBookings(token: string, dateIst?: string): Promise<ApiResult<BookingDTO[]>> {
    return this.post<BookingDTO[]>('bookings.listAll', { dateIst: dateIst ?? null }, token);
  }

  listMyPublishedResults(token: string): Promise<ApiResult<PublishedEvaluationDTO[]>> {
    return this.post<PublishedEvaluationDTO[]>('results.listMine', {}, token);
  }

  listMyWaitlists(token: string): Promise<ApiResult<WaitlistDTO[]>> {
    return this.post<WaitlistDTO[]>('waitlist.listMine', {}, token);
  }

  joinWaitlist(token: string, payload: JoinWaitlistPayload): Promise<ApiResult<WaitlistDTO>> {
    return this.post<WaitlistDTO>('waitlist.join', { ...payload }, token);
  }

  leaveWaitlist(token: string, waitlistId: string): Promise<ApiResult<WaitlistDTO>> {
    return this.post<WaitlistDTO>('waitlist.leave', { waitlistId }, token);
  }

  listMySwitchRequests(token: string): Promise<ApiResult<SlotSwitchRequestDTO[]>> {
    return this.post<SlotSwitchRequestDTO[]>('switchRequests.listMine', {}, token);
  }

  createSwitchRequest(
    token: string,
    payload: CreateSwitchRequestPayload,
  ): Promise<ApiResult<SlotSwitchRequestDTO>> {
    return this.post<SlotSwitchRequestDTO>('switchRequests.create', { ...payload }, token);
  }

  cancelSwitchRequest(
    token: string,
    requestId: string,
  ): Promise<ApiResult<SlotSwitchRequestDTO>> {
    return this.post<SlotSwitchRequestDTO>('switchRequests.cancel', { requestId }, token);
  }

  createManualBooking(
    token: string,
    payload: ManualBookingPayload,
  ): Promise<ApiResult<BookingDTO>> {
    return this.post<BookingDTO>('admin.manualBooking', { ...payload }, token);
  }

  assignInterviewer(
    token: string,
    payload: AssignInterviewerPayload,
  ): Promise<ApiResult<BookingDTO>> {
    return this.post<BookingDTO>('bookings.assignInterviewer', { ...payload }, token);
  }

  listAllWaitlists(token: string): Promise<ApiResult<WaitlistDTO[]>> {
    return this.post<WaitlistDTO[]>('waitlist.listAll', {}, token);
  }

  updateWaitlistStatus(
    token: string,
    payload: UpdateWaitlistStatusPayload,
  ): Promise<ApiResult<WaitlistDTO>> {
    return this.post<WaitlistDTO>('waitlist.updateStatus', { ...payload }, token);
  }

  listAllSwitchRequests(token: string): Promise<ApiResult<SlotSwitchRequestDTO[]>> {
    return this.post<SlotSwitchRequestDTO[]>('switchRequests.listAll', {}, token);
  }

  reviewSwitchRequest(
    token: string,
    payload: ReviewSwitchRequestPayload,
  ): Promise<ApiResult<SlotSwitchRequestDTO>> {
    return this.post<SlotSwitchRequestDTO>('switchRequests.review', { ...payload }, token);
  }

  listAssignedBookings(token: string): Promise<ApiResult<BookingDTO[]>> {
    return this.post<BookingDTO[]>('bookings.listAssigned', {}, token);
  }

  markAttendance(token: string, payload: MarkAttendancePayload): Promise<ApiResult<BookingDTO>> {
    return this.post<BookingDTO>('bookings.markAttendance', { ...payload }, token);
  }

  listEvaluations(token: string): Promise<ApiResult<EvaluationDTO[]>> {
    return this.post<EvaluationDTO[]>('evaluations.list', {}, token);
  }

  saveEvaluation(token: string, payload: SaveEvaluationPayload): Promise<ApiResult<EvaluationDTO>> {
    return this.post<EvaluationDTO>('evaluations.save', { ...payload }, token);
  }

  publishEvaluation(token: string, payload: PublishEvaluationPayload): Promise<ApiResult<EvaluationDTO>> {
    return this.post<EvaluationDTO>('evaluations.publish', { ...payload }, token);
  }

  listChangeRequests(token: string): Promise<ApiResult<ChangeRequestDTO[]>> {
    return this.post<ChangeRequestDTO[]>('changeRequests.list', {}, token);
  }

  createChangeRequest(token: string, payload: CreateChangeRequestPayload): Promise<ApiResult<ChangeRequestDTO>> {
    return this.post<ChangeRequestDTO>('changeRequests.create', { ...payload }, token);
  }

  updateChangeRequest(token: string, payload: UpdateChangeRequestPayload): Promise<ApiResult<ChangeRequestDTO>> {
    return this.post<ChangeRequestDTO>('changeRequests.update', { ...payload }, token);
  }

  listDemos(token: string): Promise<ApiResult<TechnicalDemoDTO[]>> {
    return this.post<TechnicalDemoDTO[]>('demos.list', {}, token);
  }

  createDemo(token: string, payload: CreateDemoPayload): Promise<ApiResult<TechnicalDemoDTO>> {
    return this.post<TechnicalDemoDTO>('demos.create', { ...payload }, token);
  }

  updateDemo(token: string, payload: UpdateDemoPayload): Promise<ApiResult<TechnicalDemoDTO>> {
    return this.post<TechnicalDemoDTO>('demos.update', { ...payload }, token);
  }

  listNotifications(token: string): Promise<ApiResult<NotificationDTO[]>> {
    return this.post<NotificationDTO[]>('notifications.list', {}, token);
  }

  retryNotification(token: string, notificationId: string): Promise<ApiResult<NotificationDTO>> {
    return this.post<NotificationDTO>('notifications.retry', { notificationId }, token);
  }

  processNotifications(token: string): Promise<ApiResult<{ sent: number; failed: number }>> {
    return this.post<{ sent: number; failed: number }>('notifications.process', {}, token);
  }

  getReport(token: string, payload: ReportRangePayload): Promise<ApiResult<ReportDTO>> {
    return this.post<ReportDTO>('reports.get', { ...payload }, token);
  }

  exportReport(token: string, payload: ExportReportPayload): Promise<ApiResult<ExportDTO>> {
    return this.post<ExportDTO>('reports.export', { ...payload }, token);
  }
}
