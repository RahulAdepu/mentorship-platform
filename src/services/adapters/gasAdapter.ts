import { createRequestId } from '@/lib/validators';
import type {
  AuditEventDTO,
  BookingDTO,
  HealthDTO,
  PlatformSettings,
  PublishedEvaluationDTO,
  SessionDTO,
  SlotDTO,
  SlotSwitchRequestDTO,
  UserDTO,
  WaitlistDTO,
} from '@/types/domain';
import type {
  ApiAdapter,
  ApiResult,
  AssignInterviewerPayload,
  CancelBookingPayload,
  CreateBookingPayload,
  CreateSwitchRequestPayload,
  GenerateSaturdaySlotsPayload,
  InviteUserPayload,
  JoinWaitlistPayload,
  ListUsersFilters,
  ManualBookingPayload,
  RequestOtpPayload,
  RequestOtpResponse,
  RescheduleBookingPayload,
  ReviewSwitchRequestPayload,
  TransferOwnershipPayload,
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
      const response = await fetch(this.endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({
          action,
          token: token ?? null,
          requestId,
          payload,
        }),
        redirect: 'follow',
      });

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
}
