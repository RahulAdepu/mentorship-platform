import { createRequestId, isValidEmail, isValidOtp, normalizeEmail } from '@/lib/validators';
import { CANONICAL_TIMEZONE, detectUserTimezone } from '@/lib/timezone';
import { hasPermission, isAdminRole } from '@/lib/rbac';
import {
  generateSaturdayTemplateSlots,
  getUpcomingSaturdaysIst,
  isSaturdayIst,
} from '@/lib/scheduling';
import { DEFAULT_PLATFORM_SETTINGS } from '@/services/schema';
import type {
  AuditEventDTO,
  BookingDTO,
  EvaluationRecord,
  HealthDTO,
  InterviewSlotRecord,
  PlatformSettings,
  PublishedEvaluationDTO,
  Role,
  SessionDTO,
  SlotDTO,
  SlotSwitchRequestRecord,
  SlotSwitchRequestDTO,
  UserDTO,
  UserStatus,
  WaitlistDTO,
  WaitlistRecord,
} from '@/types/domain';
import type {
  ApiAdapter,
  ApiResult,
  CancelBookingPayload,
  CreateBookingPayload,
  CreateSwitchRequestPayload,
  GenerateSaturdaySlotsPayload,
  InviteUserPayload,
  JoinWaitlistPayload,
  ListUsersFilters,
  RequestOtpPayload,
  RequestOtpResponse,
  RescheduleBookingPayload,
  TransferOwnershipPayload,
  UpdateSelfProfilePayload,
  UpdateSlotPayload,
  UpdateUserRolePayload,
  UpdateUserStatusPayload,
  VerifyOtpPayload,
} from '@/services/contract';

interface StoredChallenge {
  email: string;
  code: string;
  expiresAt: number;
  attempts: number;
}

interface StoredSession {
  token: string;
  userId: string;
  expiresAt: number;
}

const OTP_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_ADMIN_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_USER_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const VALID_ROLES: readonly Role[] = ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'];

const SEED_USERS: UserDTO[] = [
  {
    id: 'usr_founder_01',
    email: 'founder@example.com',
    fullName: 'Aarav Mehta',
    role: 'FOUNDER',
    emailVerified: true,
    status: 'ACTIVE',
    timezone: 'Asia/Kolkata',
    lastLoginAt: null,
  },
  {
    id: 'usr_cofounder_01',
    email: 'cofounder@example.com',
    fullName: 'Priya Nair',
    role: 'CO_FOUNDER',
    emailVerified: true,
    status: 'ACTIVE',
    timezone: 'Asia/Kolkata',
    lastLoginAt: null,
  },
  {
    id: 'usr_interviewer_01',
    email: 'interviewer@example.com',
    fullName: 'Rohan Kulkarni',
    role: 'INTERVIEWER',
    emailVerified: true,
    status: 'ACTIVE',
    timezone: 'Asia/Kolkata',
    lastLoginAt: null,
  },
  {
    id: 'usr_candidate_01',
    email: 'candidate@example.com',
    fullName: 'Ananya Verma',
    role: 'CANDIDATE',
    emailVerified: true,
    status: 'ACTIVE',
    timezone: 'America/New_York',
    lastLoginAt: null,
  },
  {
    id: 'usr_candidate_02',
    email: 'dev.patel@example.com',
    fullName: 'Dev Patel',
    role: 'CANDIDATE',
    emailVerified: false,
    status: 'INVITED',
    timezone: 'Europe/London',
    lastLoginAt: null,
  },
];

function generateSixDigitCode(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return String((buf[0] ?? 0) % 1_000_000).padStart(6, '0');
  }
  return String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
}

function generateSessionToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `tok_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

function sanitizeName(raw: string): string {
  return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 100);
}

/**
 * In-memory Local Dev Adapter used ONLY when VITE_API_MODE=local.
 * Mirrors backend/gas/Rbac.gs and Security.gs enforcement rules for local testing.
 * Clearly flagged in the UI; does NOT send real Gmail or Calendar requests.
 */
interface LocalBookingRecord {
  id: string;
  slotId: string;
  candidateId: string;
  status: BookingDTO['status'];
  attendance: BookingDTO['attendance'];
  topicNote: string;
  cancelReason: string;
  calendarSyncStatus: BookingDTO['calendarSyncStatus'];
  rescheduledFromId: string | null;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export class LocalDevAdapter implements ApiAdapter {
  readonly mode = 'local' as const;
  private users = new Map<string, UserDTO>(SEED_USERS.map((u) => [u.id, { ...u }]));
  private challenges = new Map<string, StoredChallenge>();
  private sessions = new Map<string, StoredSession>();
  private lastOtpRequest = new Map<string, number>();
  private auditEvents: AuditEventDTO[] = [];
  private settings: PlatformSettings = {
    ...DEFAULT_PLATFORM_SETTINGS,
    defaultBreaks: DEFAULT_PLATFORM_SETTINGS.defaultBreaks.map((b) => ({ ...b })),
    defaultRubric: DEFAULT_PLATFORM_SETTINGS.defaultRubric.map((r) => ({ ...r })),
  };
  private slots = new Map<string, InterviewSlotRecord>();
  private bookings = new Map<string, LocalBookingRecord>();
  private evaluations = new Map<string, EvaluationRecord>();
  private waitlists = new Map<string, WaitlistRecord>();
  private switchRequests = new Map<string, SlotSwitchRequestRecord>();

  constructor() {
    // Seed the next upcoming Saturday (at least 48h out so booking deadlines are open in dev!)
    const nextSats = getUpcomingSaturdaysIst(2);
    const defaultSat = nextSats[1] ?? nextSats[0];
    if (defaultSat) {
      this.seedSaturdaySlotsInternal(defaultSat);
    }
    this.seedCandidateHistorySample();
  }

  private seedCandidateHistorySample(): void {
    const pastSlotId = 'slt_past_sample_01';
    const ts = '2026-12-12T04:30:00.000Z';
    this.slots.set(pastSlotId, {
      id: pastSlotId,
      dateIst: '2026-12-12',
      startUtc: ts,
      endUtc: '2026-12-12T05:30:00.000Z',
      durationMin: 60,
      bufferMin: 15,
      capacity: 2,
      bookedCount: 1,
      assignedInterviewerIds: ['usr_interviewer_01'],
      slotType: 'INTERVIEW',
      label: 'Slot 1 (Prior Round)',
      status: 'COMPLETED' as unknown as InterviewSlotRecord['status'],
      bookingDeadlineUtc: '2026-12-11T04:30:00.000Z',
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    });

    const pastBookingId = 'bkg_past_sample_01';
    this.bookings.set(pastBookingId, {
      id: pastBookingId,
      slotId: pastSlotId,
      candidateId: 'usr_candidate_01',
      status: 'COMPLETED',
      attendance: 'PRESENT',
      topicNote: 'DSA & Frontend Fundamentals',
      cancelReason: '',
      calendarSyncStatus: 'SYNCED',
      rescheduledFromId: null,
      idempotencyKey: 'seed_past_01',
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    });

    // Seed ONE published evaluation (candidate-visible, privateNotes stripped!)
    this.evaluations.set('evl_pub_sample_01', {
      id: 'evl_pub_sample_01',
      bookingId: pastBookingId,
      interviewerId: 'usr_interviewer_01',
      criteriaScores: [
        { criterionId: 'problem_solving', label: 'Problem Solving & Approach', score: 4, maxScore: 5 },
        { criterionId: 'fundamentals', label: 'Core Fundamentals', score: 4, maxScore: 5 },
        { criterionId: 'communication', label: 'Communication & Clarity', score: 5, maxScore: 5 },
        { criterionId: 'ownership', label: 'Mindset & Ownership', score: 4, maxScore: 5 },
      ],
      overallScore: 4.3,
      outcome: 'YES',
      privateNotes: 'CONFIDENTIAL_INTERNAL_NOTE_MUST_NEVER_LEAK',
      candidateFeedback: 'Strong structured communication and clear decomposition of edge cases. Practice dynamic programming patterns before the next round.',
      isPublished: true,
      publishedAt: '2026-12-13T08:00:00.000Z',
      publishedBy: 'usr_founder_01',
      createdAt: '2026-12-12T06:00:00.000Z',
      updatedAt: '2026-12-13T08:00:00.000Z',
      version: 1,
    });

    // Seed ONE unpublished draft evaluation (MUST NEVER appear in candidate results!)
    this.evaluations.set('evl_draft_sample_01', {
      id: 'evl_draft_sample_01',
      bookingId: pastBookingId,
      interviewerId: 'usr_interviewer_01',
      criteriaScores: [
        { criterionId: 'problem_solving', label: 'Problem Solving & Approach', score: 2, maxScore: 5 },
      ],
      overallScore: 2,
      outcome: 'NEEDS_FOLLOWUP',
      privateNotes: 'UNPUBLISHED_DRAFT_SECRET_DO_NOT_EXPOSE',
      candidateFeedback: 'Draft feedback not yet reviewed by admin.',
      isPublished: false,
      publishedAt: null,
      publishedBy: null,
      createdAt: '2026-12-12T06:30:00.000Z',
      updatedAt: '2026-12-12T06:30:00.000Z',
      version: 1,
    });
  }

  private toWaitlistDTO(w: WaitlistRecord, includeCandidateName: boolean): WaitlistDTO {
    const slot = w.preferredSlotId ? this.slots.get(w.preferredSlotId) : undefined;
    const user = this.users.get(w.candidateId);
    return {
      id: w.id,
      candidateId: w.candidateId,
      ...(includeCandidateName && user ? { candidateName: user.fullName } : {}),
      targetDateIst: w.targetDateIst,
      preferredSlotId: w.preferredSlotId,
      preferredSlotLabel: slot ? `${slot.dateIst} · ${slot.label}` : null,
      status: w.status,
      position: w.position,
      offerExpiresAt: w.offerExpiresAt,
      createdAt: w.createdAt,
    };
  }

  private toSwitchRequestDTO(r: SlotSwitchRequestRecord, includeRequesterName: boolean): SlotSwitchRequestDTO {
    const reqBooking = this.bookings.get(r.requesterBookingId);
    const curSlot = reqBooking ? this.slots.get(reqBooking.slotId) : undefined;
    const targetSlot = r.targetSlotId ? this.slots.get(r.targetSlotId) : undefined;
    const user = this.users.get(r.requesterId);
    return {
      id: r.id,
      requesterBookingId: r.requesterBookingId,
      requesterId: r.requesterId,
      ...(includeRequesterName && user ? { requesterName: user.fullName } : {}),
      currentSlotLabel: curSlot ? `${curSlot.dateIst} · ${curSlot.label}` : r.requesterBookingId,
      targetSlotId: r.targetSlotId,
      targetSlotLabel: targetSlot ? `${targetSlot.dateIst} · ${targetSlot.label}` : null,
      reason: r.reason,
      status: r.status,
      reviewNote: r.reviewNote,
      createdAt: r.createdAt,
    };
  }

  private seedSaturdaySlotsInternal(dateIst: string): InterviewSlotRecord[] {
    const generated = generateSaturdayTemplateSlots({
      dateIst,
      windowStartHourIst: this.settings.windowStartHourIst,
      windowEndHourIst: this.settings.windowEndHourIst,
      durationMin: this.settings.defaultDurationMin,
      bufferMin: this.settings.bufferMinutes,
      breaks: this.settings.defaultBreaks,
      capacity: this.settings.defaultCapacityPerSlot,
      bookingDeadlineHours: this.settings.bookingDeadlineHours,
    });
    const ts = new Date().toISOString();
    const out: InterviewSlotRecord[] = [];
    for (const g of generated) {
      const rec: InterviewSlotRecord = {
        id: `slt_${createRequestId().slice(0, 8)}`,
        dateIst: g.dateIst,
        startUtc: g.startUtc,
        endUtc: g.endUtc,
        durationMin: g.durationMin,
        bufferMin: g.bufferMin,
        capacity: g.capacity,
        bookedCount: 0,
        assignedInterviewerIds: [],
        slotType: g.slotType,
        label: g.label,
        status: g.status,
        bookingDeadlineUtc: g.bookingDeadlineUtc,
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      };
      this.slots.set(rec.id, rec);
      out.push(rec);
    }
    return out;
  }

  private toSlotDTO(slot: InterviewSlotRecord): SlotDTO {
    return {
      id: slot.id,
      dateIst: slot.dateIst,
      startUtc: slot.startUtc,
      endUtc: slot.endUtc,
      durationMin: slot.durationMin,
      bufferMin: slot.bufferMin,
      capacity: slot.capacity,
      bookedCount: slot.bookedCount,
      availableSeats: Math.max(0, slot.capacity - slot.bookedCount),
      slotType: slot.slotType,
      label: slot.label,
      status: slot.status,
      bookingDeadlineUtc: slot.bookingDeadlineUtc,
    };
  }

  private toBookingDTO(booking: LocalBookingRecord, includeCandidateInfo: boolean): BookingDTO {
    const slot = this.slots.get(booking.slotId);
    const candidate = this.users.get(booking.candidateId);
    return {
      id: booking.id,
      slotId: booking.slotId,
      slotDateIst: slot?.dateIst ?? '',
      slotStartUtc: slot?.startUtc ?? '',
      slotEndUtc: slot?.endUtc ?? '',
      slotDurationMin: slot?.durationMin ?? 60,
      slotLabel: slot?.label ?? '',
      candidateId: booking.candidateId,
      ...(includeCandidateInfo && candidate
        ? { candidateName: candidate.fullName, candidateEmail: candidate.email }
        : {}),
      status: booking.status,
      attendance: booking.attendance,
      topicNote: booking.topicNote,
      cancelReason: booking.cancelReason,
      calendarSyncStatus: booking.calendarSyncStatus,
      rescheduledFromId: booking.rescheduledFromId,
      createdAt: booking.createdAt,
      updatedAt: booking.updatedAt,
    };
  }

  private findUserByEmail(email: string): UserDTO | undefined {
    const normalized = normalizeEmail(email);
    for (const user of this.users.values()) {
      if (user.email === normalized) return user;
    }
    return undefined;
  }

  private resolveActor(token: string): UserDTO | null {
    if (!token) return null;
    const session = this.sessions.get(token);
    if (!session || session.expiresAt < Date.now()) {
      if (session) this.sessions.delete(token);
      return null;
    }
    const user = this.users.get(session.userId);
    if (!user || user.status !== 'ACTIVE') return null;
    return user;
  }

  private revokeUserSessions(userId: string): void {
    for (const [token, sess] of this.sessions.entries()) {
      if (sess.userId === userId) {
        this.sessions.delete(token);
      }
    }
  }

  private countActiveFounders(): number {
    let count = 0;
    for (const user of this.users.values()) {
      if (user.role === 'FOUNDER' && user.status === 'ACTIVE') count += 1;
    }
    return count;
  }

  private recordAudit(
    actor: UserDTO,
    action: string,
    entityType: string,
    entityId: string,
    summary: string,
  ): void {
    this.auditEvents.unshift({
      id: `aud_${createRequestId().slice(0, 8)}`,
      timestampUtc: new Date().toISOString(),
      actorId: actor.id,
      actorRole: actor.role,
      action,
      entityType,
      entityId,
      summary,
    });
    if (this.auditEvents.length > 200) {
      this.auditEvents.length = 200;
    }
  }

  private checkModifyTarget(
    actor: UserDTO,
    target: UserDTO | undefined,
    nextRole?: Role,
    nextStatus?: UserStatus,
  ): Extract<ApiResult<never>, { ok: false }> | null {
    const requestId = createRequestId();
    if (!hasPermission(actor.role, 'users.manage')) {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'You do not have permission for this action.' },
      };
    }
    if (!target) {
      return {
        ok: false,
        requestId,
        error: { code: 'NOT_FOUND', message: 'User not found.' },
      };
    }
    if (actor.role === 'CO_FOUNDER') {
      if (target.role === 'FOUNDER') {
        return {
          ok: false,
          requestId,
          error: {
            code: 'FORBIDDEN',
            message: 'Co-Founders cannot modify or suspend a Founder account.',
          },
        };
      }
      if (nextRole === 'FOUNDER') {
        return {
          ok: false,
          requestId,
          error: {
            code: 'FORBIDDEN',
            message: 'Only a Founder can assign the Founder role.',
          },
        };
      }
    }
    if (target.role === 'FOUNDER' && target.status === 'ACTIVE') {
      const demoting = nextRole !== undefined && nextRole !== 'FOUNDER';
      const suspending = nextStatus !== undefined && nextStatus !== 'ACTIVE';
      if ((demoting || suspending) && this.countActiveFounders() <= 1) {
        return {
          ok: false,
          requestId,
          error: {
            code: 'CONFLICT',
            message: 'Cannot demote or suspend the last active Founder. Transfer ownership first.',
          },
        };
      }
    }
    return null;
  }

  async health(): Promise<ApiResult<HealthDTO>> {
    return {
      ok: true,
      requestId: createRequestId(),
      data: {
        status: 'ok',
        mode: 'local',
        environment: import.meta.env.VITE_APP_ENV || 'development',
        timestampUtc: new Date().toISOString(),
      },
    };
  }

  async requestOtp(payload: RequestOtpPayload): Promise<ApiResult<RequestOtpResponse>> {
    const requestId = createRequestId();
    const email = normalizeEmail(payload.email);

    if (!isValidEmail(email)) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Please enter a valid email address.' },
      };
    }

    const now = Date.now();
    const last = this.lastOtpRequest.get(email);
    if (last && now - last < 5000) {
      return {
        ok: false,
        requestId,
        error: {
          code: 'RATE_LIMITED',
          message: 'Please wait a few seconds before requesting another code.',
        },
      };
    }

    const existing = this.findUserByEmail(email);
    if (!existing || existing.status === 'SUSPENDED') {
      return {
        ok: false,
        requestId,
        error: {
          code: 'FORBIDDEN',
          message:
            'This email is not active on the invite list. In local demo mode, try one of the sample role emails shown below.',
        },
      };
    }

    const code = generateSixDigitCode();
    this.challenges.set(email, {
      email,
      code,
      expiresAt: now + OTP_TTL_MS,
      attempts: 0,
    });
    this.lastOtpRequest.set(email, now);

    return {
      ok: true,
      requestId,
      data: {
        sent: true,
        expiresInSeconds: OTP_TTL_MS / 1000,
        devPreviewCode: code,
      },
    };
  }

  async verifyOtp(payload: VerifyOtpPayload): Promise<ApiResult<SessionDTO>> {
    const requestId = createRequestId();
    const email = normalizeEmail(payload.email);
    const code = payload.code.trim();

    if (!isValidEmail(email) || !isValidOtp(code)) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Enter a valid email and 6-digit verification code.' },
      };
    }

    const challenge = this.challenges.get(email);
    if (!challenge || challenge.expiresAt < Date.now()) {
      return {
        ok: false,
        requestId,
        error: { code: 'UNAUTHORIZED', message: 'Verification code is invalid or expired.' },
      };
    }

    if (challenge.attempts >= MAX_OTP_ATTEMPTS) {
      this.challenges.delete(email);
      return {
        ok: false,
        requestId,
        error: { code: 'RATE_LIMITED', message: 'Too many invalid attempts. Request a new code.' },
      };
    }

    if (challenge.code !== code) {
      challenge.attempts += 1;
      return {
        ok: false,
        requestId,
        error: { code: 'UNAUTHORIZED', message: 'Incorrect verification code.' },
      };
    }

    const user = this.findUserByEmail(email);
    if (!user || user.status === 'SUSPENDED') {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'Account is not active.' },
      };
    }

    this.challenges.delete(email);

    const updatedUser: UserDTO = {
      ...user,
      emailVerified: true,
      status: 'ACTIVE',
      timezone: payload.timezone || detectUserTimezone(),
      lastLoginAt: new Date().toISOString(),
    };
    this.users.set(updatedUser.id, updatedUser);

    const token = generateSessionToken();
    const ttl =
      updatedUser.role === 'FOUNDER' || updatedUser.role === 'CO_FOUNDER'
        ? SESSION_TTL_ADMIN_MS
        : SESSION_TTL_USER_MS;
    const expiresAtMs = Date.now() + ttl;
    this.sessions.set(token, {
      token,
      userId: updatedUser.id,
      expiresAt: expiresAtMs,
    });

    this.recordAudit(updatedUser, 'auth.login', 'user', updatedUser.id, 'Signed in via Email OTP');

    return {
      ok: true,
      requestId,
      data: {
        token,
        expiresAt: new Date(expiresAtMs).toISOString(),
        user: { ...updatedUser },
      },
    };
  }

  async getSession(token: string): Promise<ApiResult<UserDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return {
        ok: false,
        requestId,
        error: { code: 'UNAUTHORIZED', message: 'Session expired. Please sign in again.' },
      };
    }
    return { ok: true, requestId, data: { ...actor } };
  }

  async logout(token: string): Promise<ApiResult<{ revoked: boolean }>> {
    const actor = this.resolveActor(token);
    if (actor) {
      this.recordAudit(actor, 'auth.logout', 'user', actor.id, 'Signed out and revoked session');
    }
    this.sessions.delete(token);
    return { ok: true, requestId: createRequestId(), data: { revoked: true } };
  }

  async listUsers(token: string, filters?: ListUsersFilters): Promise<ApiResult<UserDTO[]>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'users.manage')) {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'You do not have permission to list users.' },
      };
    }

    const search = (filters?.search ?? '').trim().toLowerCase();
    const list = Array.from(this.users.values())
      .filter((u) => {
        if (filters?.role && filters.role !== 'ALL' && u.role !== filters.role) return false;
        if (filters?.status && filters.status !== 'ALL' && u.status !== filters.status) return false;
        if (
          search &&
          !u.email.toLowerCase().includes(search) &&
          !u.fullName.toLowerCase().includes(search)
        ) {
          return false;
        }
        return true;
      })
      .map((u) => ({ ...u }));

    return { ok: true, requestId, data: list };
  }

  async inviteUser(token: string, payload: InviteUserPayload): Promise<ApiResult<UserDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'users.manage')) {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'You do not have permission to invite users.' },
      };
    }

    const email = normalizeEmail(payload.email);
    const fullName = sanitizeName(payload.fullName);
    if (!isValidEmail(email) || fullName.length < 2) {
      return {
        ok: false,
        requestId,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Provide a valid email and full name (at least 2 characters).',
        },
      };
    }
    if (!VALID_ROLES.includes(payload.role)) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid role selected.' },
      };
    }
    if (actor.role === 'CO_FOUNDER' && payload.role === 'FOUNDER') {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'Only a Founder can invite another Founder.' },
      };
    }
    if (this.findUserByEmail(email)) {
      return {
        ok: false,
        requestId,
        error: { code: 'CONFLICT', message: 'A user with this email already exists.' },
      };
    }

    const newUser: UserDTO = {
      id: `usr_${createRequestId().slice(0, 8)}`,
      email,
      fullName,
      role: payload.role,
      emailVerified: false,
      status: 'INVITED',
      timezone: payload.timezone || CANONICAL_TIMEZONE,
      lastLoginAt: null,
    };
    this.users.set(newUser.id, newUser);
    this.recordAudit(
      actor,
      'users.invite',
      'user',
      newUser.id,
      `Invited ${newUser.email} as ${newUser.role}`,
    );

    return { ok: true, requestId, data: { ...newUser } };
  }

  async updateUserRole(token: string, payload: UpdateUserRolePayload): Promise<ApiResult<UserDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!VALID_ROLES.includes(payload.role)) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid role selected.' },
      };
    }

    const target = this.users.get(payload.userId);
    const denied = this.checkModifyTarget(actor, target, payload.role, undefined);
    if (denied) return denied;

    const updated: UserDTO = { ...target!, role: payload.role };
    this.users.set(updated.id, updated);
    this.recordAudit(
      actor,
      'users.updateRole',
      'user',
      updated.id,
      `Changed ${updated.email} role from ${target!.role} to ${payload.role}`,
    );
    return { ok: true, requestId, data: { ...updated } };
  }

  async updateUserStatus(
    token: string,
    payload: UpdateUserStatusPayload,
  ): Promise<ApiResult<UserDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (payload.status !== 'ACTIVE' && payload.status !== 'SUSPENDED') {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Status must be ACTIVE or SUSPENDED.' },
      };
    }

    const target = this.users.get(payload.userId);
    const denied = this.checkModifyTarget(actor, target, undefined, payload.status);
    if (denied) return denied;

    const updated: UserDTO = { ...target!, status: payload.status };
    this.users.set(updated.id, updated);

    if (payload.status === 'SUSPENDED') {
      this.revokeUserSessions(updated.id);
    }

    this.recordAudit(
      actor,
      'users.updateStatus',
      'user',
      updated.id,
      `Changed ${updated.email} status to ${payload.status}`,
    );
    return { ok: true, requestId, data: { ...updated } };
  }

  async transferOwnership(
    token: string,
    payload: TransferOwnershipPayload,
  ): Promise<ApiResult<{ previousOwner: UserDTO; newOwner: UserDTO }>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'ownership.manage')) {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'Only the primary Founder can transfer ownership.' },
      };
    }

    const target = this.users.get(payload.targetUserId);
    if (!target || target.status !== 'ACTIVE') {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Target account must be an active user.' },
      };
    }
    if (target.id === actor.id) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'You are already the primary owner.' },
      };
    }
    if (normalizeEmail(payload.confirmEmail) !== target.email) {
      return {
        ok: false,
        requestId,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Confirmation email does not match the selected account.',
        },
      };
    }

    const previousOwner: UserDTO = { ...actor, role: 'CO_FOUNDER' };
    const newOwner: UserDTO = { ...target, role: 'FOUNDER' };
    this.users.set(previousOwner.id, previousOwner);
    this.users.set(newOwner.id, newOwner);

    this.recordAudit(
      actor,
      'ownership.transfer',
      'user',
      newOwner.id,
      `Transferred primary ownership from ${previousOwner.email} to ${newOwner.email}`,
    );

    return {
      ok: true,
      requestId,
      data: { previousOwner: { ...previousOwner }, newOwner: { ...newOwner } },
    };
  }

  async updateSelfProfile(
    token: string,
    payload: UpdateSelfProfilePayload,
  ): Promise<ApiResult<UserDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }

    const fullName = sanitizeName(payload.fullName);
    const timezone = sanitizeName(payload.timezone);
    if (fullName.length < 2) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Full name must be at least 2 characters.' },
      };
    }

    // Explicitly allowlist editable fields ONLY — blocks mass-assignment of role/status/id/emailVerified.
    const updated: UserDTO = {
      ...actor,
      fullName,
      timezone: timezone || actor.timezone,
    };
    this.users.set(updated.id, updated);
    this.recordAudit(actor, 'profile.updateSelf', 'user', actor.id, 'Updated own profile details');

    return { ok: true, requestId, data: { ...updated } };
  }

  async listIdentityAudit(token: string): Promise<ApiResult<AuditEventDTO[]>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'audit.view')) {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'You do not have permission to view audit logs.' },
      };
    }
    return { ok: true, requestId, data: this.auditEvents.map((e) => ({ ...e })) };
  }

  // --- Phase 4: Interview Booking & Schedule Controls ---
  async getSettings(token: string): Promise<ApiResult<PlatformSettings>> {
    const requestId = createRequestId();
    if (!this.resolveActor(token)) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    return {
      ok: true,
      requestId,
      data: {
        ...this.settings,
        defaultBreaks: this.settings.defaultBreaks.map((b) => ({ ...b })),
        defaultRubric: this.settings.defaultRubric.map((r) => ({ ...r })),
      },
    };
  }

  async updateSettings(
    token: string,
    patch: Partial<PlatformSettings>,
  ): Promise<ApiResult<PlatformSettings>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'settings.manage')) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'Admin access required.' } };
    }

    const nextStart = patch.windowStartHourIst ?? this.settings.windowStartHourIst;
    const nextEnd = patch.windowEndHourIst ?? this.settings.windowEndHourIst;
    if (nextStart < 0 || nextEnd > 24 || nextEnd <= nextStart) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'End hour must be greater than start hour (0–24 IST).' },
      };
    }
    if (
      patch.defaultDurationMin !== undefined &&
      patch.defaultDurationMin !== 45 &&
      patch.defaultDurationMin !== 60
    ) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Slot duration must be 45 or 60 minutes.' },
      };
    }
    if (patch.bufferMinutes !== undefined && (patch.bufferMinutes < 0 || patch.bufferMinutes > 60)) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Buffer time must be between 0 and 60 minutes.' },
      };
    }
    if (patch.defaultCapacityPerSlot !== undefined && patch.defaultCapacityPerSlot < 1) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Capacity per slot must be at least 1.' },
      };
    }

    this.settings = {
      ...this.settings,
      ...(patch.bookingsOpen !== undefined ? { bookingsOpen: Boolean(patch.bookingsOpen) } : {}),
      ...(patch.registrationMode !== undefined ? { registrationMode: patch.registrationMode } : {}),
      ...(patch.defaultDurationMin !== undefined ? { defaultDurationMin: patch.defaultDurationMin } : {}),
      ...(patch.bufferMinutes !== undefined ? { bufferMinutes: Math.round(patch.bufferMinutes) } : {}),
      windowStartHourIst: Math.round(nextStart),
      windowEndHourIst: Math.round(nextEnd),
      ...(patch.cancelCutoffHours !== undefined
        ? { cancelCutoffHours: Math.max(0, Math.round(patch.cancelCutoffHours)) }
        : {}),
      ...(patch.bookingDeadlineHours !== undefined
        ? { bookingDeadlineHours: Math.max(0, Math.round(patch.bookingDeadlineHours)) }
        : {}),
      ...(patch.maxActiveBookingsPerCandidate !== undefined
        ? { maxActiveBookingsPerCandidate: Math.max(1, Math.round(patch.maxActiveBookingsPerCandidate)) }
        : {}),
      ...(patch.defaultCapacityPerSlot !== undefined
        ? { defaultCapacityPerSlot: Math.round(patch.defaultCapacityPerSlot) }
        : {}),
      ...(patch.defaultBreaks !== undefined
        ? {
            defaultBreaks: patch.defaultBreaks
              .filter((b) => b.endMinuteIst > b.startMinuteIst && b.label.trim().length > 0)
              .map((b) => ({
                id: b.id || `brk_${createRequestId().slice(0, 6)}`,
                label: sanitizeName(b.label),
                startMinuteIst: Math.round(b.startMinuteIst),
                endMinuteIst: Math.round(b.endMinuteIst),
              })),
          }
        : {}),
    };

    this.recordAudit(actor, 'settings.update', 'system_settings', 'global', 'Updated scheduling settings');
    return this.getSettings(token);
  }

  async listSlots(token: string, dateIst?: string): Promise<ApiResult<SlotDTO[]>> {
    const requestId = createRequestId();
    if (!this.resolveActor(token)) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const list = Array.from(this.slots.values())
      .filter((s) => !dateIst || s.dateIst === dateIst)
      .sort((a, b) => a.startUtc.localeCompare(b.startUtc))
      .map((s) => this.toSlotDTO(s));
    return { ok: true, requestId, data: list };
  }

  async generateSaturdaySlots(
    token: string,
    payload: GenerateSaturdaySlotsPayload,
  ): Promise<ApiResult<SlotDTO[]>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'slots.manage')) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'Admin access required.' } };
    }
    if (!isSaturdayIst(payload.dateIst)) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Only Saturday dates are permitted for interview slots.' },
      };
    }

    const existing = Array.from(this.slots.values()).filter((s) => s.dateIst === payload.dateIst);
    if (existing.some((s) => s.bookedCount > 0)) {
      return {
        ok: false,
        requestId,
        error: {
          code: 'CONFLICT',
          message: 'This Saturday already has booked interviews. Edit slots or block breaks individually.',
        },
      };
    }
    if (existing.length > 0 && !payload.replaceOpenUnbooked) {
      return {
        ok: false,
        requestId,
        error: {
          code: 'CONFLICT',
          message: 'Slots already exist for this Saturday. Choose replace to regenerate from template.',
        },
      };
    }

    for (const s of existing) {
      this.slots.delete(s.id);
    }

    const created = this.seedSaturdaySlotsInternal(payload.dateIst);
    this.recordAudit(
      actor,
      'slots.generateSaturday',
      'interview_slots',
      payload.dateIst,
      `Generated ${created.length} template slots (with breaks) for ${payload.dateIst}`,
    );
    return { ok: true, requestId, data: created.map((s) => this.toSlotDTO(s)) };
  }

  async updateSlot(token: string, payload: UpdateSlotPayload): Promise<ApiResult<SlotDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'slots.manage')) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'Admin access required.' } };
    }

    const slot = this.slots.get(payload.slotId);
    if (!slot) {
      return { ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Slot not found.' } };
    }

    const nextCap = payload.capacity !== undefined ? Math.round(payload.capacity) : slot.capacity;
    if (slot.slotType === 'INTERVIEW' && nextCap < slot.bookedCount) {
      return {
        ok: false,
        requestId,
        error: { code: 'CONFLICT', message: 'Capacity cannot be lower than current booked count.' },
      };
    }
    if (slot.slotType === 'BREAK' && payload.status === 'OPEN') {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Panel breaks cannot be opened for booking.' },
      };
    }

    let nextStatus = payload.status ?? slot.status;
    if (slot.slotType === 'INTERVIEW' && nextStatus === 'OPEN' && slot.bookedCount >= nextCap) {
      nextStatus = 'FULL';
    } else if (
      slot.slotType === 'INTERVIEW' &&
      slot.status === 'FULL' &&
      payload.status === undefined &&
      slot.bookedCount < nextCap
    ) {
      nextStatus = 'OPEN';
    }

    const updated: InterviewSlotRecord = {
      ...slot,
      capacity: slot.slotType === 'BREAK' ? 0 : nextCap,
      status: nextStatus,
      ...(payload.label !== undefined ? { label: sanitizeName(payload.label) } : {}),
      updatedAt: new Date().toISOString(),
      version: slot.version + 1,
    };
    this.slots.set(updated.id, updated);
    this.recordAudit(actor, 'slots.update', 'interview_slots', updated.id, `Updated ${updated.label} (${updated.status})`);
    return { ok: true, requestId, data: this.toSlotDTO(updated) };
  }

  async createBooking(token: string, payload: CreateBookingPayload): Promise<ApiResult<BookingDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'bookings.book_self')) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'Your role cannot book interviews.' } };
    }
    const idemKey = String(payload.idempotencyKey || '').trim();
    if (!idemKey) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Missing idempotency key.' } };
    }

    // Synchronous critical section (mirrors LockService.getScriptLock() in GAS).
    if (!this.settings.bookingsOpen && actor.role === 'CANDIDATE') {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'Bookings are currently closed by administrators.' },
      };
    }

    for (const existing of this.bookings.values()) {
      if (existing.idempotencyKey === idemKey && existing.candidateId === actor.id) {
        return { ok: true, requestId, data: this.toBookingDTO(existing, false) };
      }
    }

    const activeCount = Array.from(this.bookings.values()).filter(
      (b) => b.candidateId === actor.id && b.status === 'CONFIRMED',
    ).length;
    if (activeCount >= this.settings.maxActiveBookingsPerCandidate) {
      return {
        ok: false,
        requestId,
        error: {
          code: 'DUPLICATE_BOOKING',
          message: 'You already have an active booking. Cancel or reschedule it first.',
        },
      };
    }

    const slot = this.slots.get(payload.slotId);
    if (!slot) {
      return { ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Slot not found.' } };
    }
    if (slot.slotType === 'BREAK' || slot.status !== 'OPEN') {
      return { ok: false, requestId, error: { code: 'SLOT_FULL', message: 'This slot is unavailable for booking.' } };
    }
    if (Date.now() > new Date(slot.bookingDeadlineUtc).getTime()) {
      return {
        ok: false,
        requestId,
        error: { code: 'CUTOFF_PASSED', message: 'Booking deadline for this slot has passed.' },
      };
    }
    if (slot.bookedCount >= slot.capacity) {
      return { ok: false, requestId, error: { code: 'SLOT_FULL', message: 'This slot is already full.' } };
    }

    const nextCount = slot.bookedCount + 1;
    const ts = new Date().toISOString();
    this.slots.set(slot.id, {
      ...slot,
      bookedCount: nextCount,
      status: nextCount >= slot.capacity ? 'FULL' : 'OPEN',
      updatedAt: ts,
      version: slot.version + 1,
    });

    const booking: LocalBookingRecord = {
      id: `bkg_${createRequestId().slice(0, 8)}`,
      slotId: slot.id,
      candidateId: actor.id,
      status: 'CONFIRMED',
      attendance: 'PENDING',
      topicNote: sanitizeName(payload.topicNote ?? '').slice(0, 300),
      cancelReason: '',
      calendarSyncStatus: 'NOT_STARTED',
      rescheduledFromId: null,
      idempotencyKey: idemKey,
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    };
    this.bookings.set(booking.id, booking);
    this.recordAudit(actor, 'bookings.create', 'bookings', booking.id, `Booked ${slot.dateIst} ${slot.label}`);
    return { ok: true, requestId, data: this.toBookingDTO(booking, false) };
  }

  async cancelBooking(token: string, payload: CancelBookingPayload): Promise<ApiResult<BookingDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const reason = sanitizeName(payload.reason);
    if (reason.length < 3) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Please provide a cancellation reason (at least 3 characters).' } };
    }

    const booking = this.bookings.get(payload.bookingId);
    if (!booking) {
      return { ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Booking not found.' } };
    }
    const admin = isAdminRole(actor.role);
    if (!admin && booking.candidateId !== actor.id) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'You can only cancel your own booking.' } };
    }
    if (booking.status !== 'CONFIRMED') {
      return { ok: false, requestId, error: { code: 'CONFLICT', message: 'Only confirmed bookings can be cancelled.' } };
    }

    const slot = this.slots.get(booking.slotId);
    if (!admin && slot) {
      const cutoffMs = new Date(slot.startUtc).getTime() - this.settings.cancelCutoffHours * 3600 * 1000;
      if (Date.now() > cutoffMs) {
        return {
          ok: false,
          requestId,
          error: { code: 'CUTOFF_PASSED', message: 'Cancellation cutoff has passed. Contact an administrator.' },
        };
      }
    }

    const ts = new Date().toISOString();
    const updatedBooking: LocalBookingRecord = {
      ...booking,
      status: 'CANCELLED',
      cancelReason: reason,
      updatedAt: ts,
      version: booking.version + 1,
    };
    this.bookings.set(updatedBooking.id, updatedBooking);

    if (slot) {
      const nextCount = Math.max(0, slot.bookedCount - 1);
      this.slots.set(slot.id, {
        ...slot,
        bookedCount: nextCount,
        status: slot.status === 'FULL' && nextCount < slot.capacity ? 'OPEN' : slot.status,
        updatedAt: ts,
        version: slot.version + 1,
      });
    }

    this.recordAudit(actor, 'bookings.cancel', 'bookings', updatedBooking.id, `Cancelled booking: ${reason}`);
    return { ok: true, requestId, data: this.toBookingDTO(updatedBooking, admin) };
  }

  async rescheduleBooking(
    token: string,
    payload: RescheduleBookingPayload,
  ): Promise<ApiResult<BookingDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const reason = sanitizeName(payload.reason);
    if (reason.length < 3) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Please provide a reschedule reason.' } };
    }

    const oldBooking = this.bookings.get(payload.bookingId);
    if (!oldBooking) {
      return { ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Booking not found.' } };
    }
    const admin = isAdminRole(actor.role);
    if (!admin && oldBooking.candidateId !== actor.id) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'You can only reschedule your own booking.' } };
    }
    if (oldBooking.status !== 'CONFIRMED') {
      return { ok: false, requestId, error: { code: 'CONFLICT', message: 'Only confirmed bookings can be rescheduled.' } };
    }
    if (!this.settings.bookingsOpen && !admin) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'Bookings are currently closed.' } };
    }

    const oldSlot = this.slots.get(oldBooking.slotId);
    if (!admin && oldSlot) {
      const cutoffMs = new Date(oldSlot.startUtc).getTime() - this.settings.cancelCutoffHours * 3600 * 1000;
      if (Date.now() > cutoffMs) {
        return { ok: false, requestId, error: { code: 'CUTOFF_PASSED', message: 'Reschedule cutoff has passed.' } };
      }
    }

    const newSlot = this.slots.get(payload.newSlotId);
    if (!newSlot || newSlot.id === oldBooking.slotId) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Choose a different available slot.' } };
    }
    if (newSlot.slotType === 'BREAK' || newSlot.status !== 'OPEN' || newSlot.bookedCount >= newSlot.capacity) {
      return { ok: false, requestId, error: { code: 'SLOT_FULL', message: 'Target slot is unavailable.' } };
    }
    if (Date.now() > new Date(newSlot.bookingDeadlineUtc).getTime()) {
      return { ok: false, requestId, error: { code: 'CUTOFF_PASSED', message: 'Target slot booking deadline has passed.' } };
    }

    const ts = new Date().toISOString();
    // Atomic swap inside critical section
    this.bookings.set(oldBooking.id, {
      ...oldBooking,
      status: 'RESCHEDULED',
      cancelReason: reason,
      updatedAt: ts,
      version: oldBooking.version + 1,
    });
    if (oldSlot) {
      const oc = Math.max(0, oldSlot.bookedCount - 1);
      this.slots.set(oldSlot.id, {
        ...oldSlot,
        bookedCount: oc,
        status: oldSlot.status === 'FULL' && oc < oldSlot.capacity ? 'OPEN' : oldSlot.status,
        updatedAt: ts,
        version: oldSlot.version + 1,
      });
    }

    const nc = newSlot.bookedCount + 1;
    this.slots.set(newSlot.id, {
      ...newSlot,
      bookedCount: nc,
      status: nc >= newSlot.capacity ? 'FULL' : 'OPEN',
      updatedAt: ts,
      version: newSlot.version + 1,
    });

    const newBooking: LocalBookingRecord = {
      id: `bkg_${createRequestId().slice(0, 8)}`,
      slotId: newSlot.id,
      candidateId: oldBooking.candidateId,
      status: 'CONFIRMED',
      attendance: 'PENDING',
      topicNote: oldBooking.topicNote,
      cancelReason: '',
      calendarSyncStatus: 'NOT_STARTED',
      rescheduledFromId: oldBooking.id,
      idempotencyKey: payload.idempotencyKey,
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    };
    this.bookings.set(newBooking.id, newBooking);
    this.recordAudit(actor, 'bookings.reschedule', 'bookings', newBooking.id, `Rescheduled from ${oldBooking.id} to ${newSlot.label}`);
    return { ok: true, requestId, data: this.toBookingDTO(newBooking, admin) };
  }

  async listMyBookings(token: string): Promise<ApiResult<BookingDTO[]>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const mine = Array.from(this.bookings.values())
      .filter((b) => b.candidateId === actor.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((b) => this.toBookingDTO(b, false));
    return { ok: true, requestId, data: mine };
  }

  async listAllBookings(token: string, dateIst?: string): Promise<ApiResult<BookingDTO[]>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'bookings.manage_all')) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'Admin access required.' } };
    }
    const list = Array.from(this.bookings.values())
      .filter((b) => !dateIst || this.slots.get(b.slotId)?.dateIst === dateIst)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((b) => this.toBookingDTO(b, true));
    return { ok: true, requestId, data: list };
  }

  // --- Phase 5: Candidate Portal (published results, waitlist, slot-switch requests) ---
  async listMyPublishedResults(token: string): Promise<ApiResult<PublishedEvaluationDTO[]>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }

    const myBookingIds = new Set(
      Array.from(this.bookings.values())
        .filter((b) => b.candidateId === actor.id)
        .map((b) => b.id),
    );

    const results: PublishedEvaluationDTO[] = [];
    for (const ev of this.evaluations.values()) {
      // Strictly exclude unpublished drafts & other candidates' records & privateNotes
      if (!ev.isPublished || !myBookingIds.has(ev.bookingId)) continue;
      const b = this.bookings.get(ev.bookingId);
      const s = b ? this.slots.get(b.slotId) : undefined;
      results.push({
        id: ev.id,
        bookingId: ev.bookingId,
        slotDateIst: s?.dateIst ?? '',
        slotLabel: s?.label ?? '',
        criteriaScores: ev.criteriaScores.map((c) => ({ ...c })),
        overallScore: ev.overallScore,
        outcome: ev.outcome,
        candidateFeedback: ev.candidateFeedback,
        publishedAt: ev.publishedAt ?? ev.updatedAt,
      });
    }
    return { ok: true, requestId, data: results };
  }

  async listMyWaitlists(token: string): Promise<ApiResult<WaitlistDTO[]>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const mine = Array.from(this.waitlists.values())
      .filter((w) => w.candidateId === actor.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((w) => this.toWaitlistDTO(w, false));
    return { ok: true, requestId, data: mine };
  }

  async joinWaitlist(token: string, payload: JoinWaitlistPayload): Promise<ApiResult<WaitlistDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'waitlist.join_self')) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'Your role cannot join the waiting list.' } };
    }
    if (!isSaturdayIst(payload.targetDateIst)) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Waiting lists are only available for Saturdays.' } };
    }

    const active = Array.from(this.waitlists.values()).filter(
      (w) =>
        w.targetDateIst === payload.targetDateIst &&
        (w.status === 'WAITING' || w.status === 'OFFERED'),
    );
    if (active.some((w) => w.candidateId === actor.id)) {
      return {
        ok: false,
        requestId,
        error: { code: 'CONFLICT', message: 'You are already on the waiting list for this Saturday.' },
      };
    }

    const ts = new Date().toISOString();
    const rec: WaitlistRecord = {
      id: `wtl_${createRequestId().slice(0, 8)}`,
      candidateId: actor.id,
      targetDateIst: payload.targetDateIst,
      preferredSlotId: payload.preferredSlotId ?? null,
      status: 'WAITING',
      position: active.length + 1,
      offerExpiresAt: null,
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    };
    this.waitlists.set(rec.id, rec);
    this.recordAudit(actor, 'waitlist.join', 'waitlists', rec.id, `Joined waitlist for ${rec.targetDateIst} (#${rec.position})`);
    return { ok: true, requestId, data: this.toWaitlistDTO(rec, false) };
  }

  async leaveWaitlist(token: string, waitlistId: string): Promise<ApiResult<WaitlistDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const rec = this.waitlists.get(waitlistId);
    if (!rec) {
      return { ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Waitlist entry not found.' } };
    }
    if (!isAdminRole(actor.role) && rec.candidateId !== actor.id) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'You can only leave your own waitlist entry.' } };
    }
    if (rec.status !== 'WAITING' && rec.status !== 'OFFERED') {
      return { ok: false, requestId, error: { code: 'CONFLICT', message: 'This waitlist entry is already closed.' } };
    }

    const updated: WaitlistRecord = {
      ...rec,
      status: 'CANCELLED',
      updatedAt: new Date().toISOString(),
      version: rec.version + 1,
    };
    this.waitlists.set(updated.id, updated);
    this.recordAudit(actor, 'waitlist.leave', 'waitlists', updated.id, `Left waitlist for ${updated.targetDateIst}`);
    return { ok: true, requestId, data: this.toWaitlistDTO(updated, false) };
  }

  async listMySwitchRequests(token: string): Promise<ApiResult<SlotSwitchRequestDTO[]>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const mine = Array.from(this.switchRequests.values())
      .filter((r) => r.requesterId === actor.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => this.toSwitchRequestDTO(r, false));
    return { ok: true, requestId, data: mine };
  }

  async createSwitchRequest(
    token: string,
    payload: CreateSwitchRequestPayload,
  ): Promise<ApiResult<SlotSwitchRequestDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!hasPermission(actor.role, 'switch_requests.create')) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'Your role cannot request slot switches.' } };
    }

    const reason = sanitizeName(payload.reason);
    if (reason.length < 3) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Provide a brief reason for the switch request.' } };
    }

    const booking = this.bookings.get(payload.requesterBookingId);
    if (!booking || booking.candidateId !== actor.id) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'You can only request a switch for your own confirmed booking.' } };
    }
    if (booking.status !== 'CONFIRMED') {
      return { ok: false, requestId, error: { code: 'CONFLICT', message: 'Only confirmed bookings are eligible for slot switching.' } };
    }

    const targetSlot = this.slots.get(payload.targetSlotId);
    if (!targetSlot || targetSlot.slotType === 'BREAK' || targetSlot.id === booking.slotId) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Select a valid different interview slot.' } };
    }

    const hasOpen = Array.from(this.switchRequests.values()).some(
      (r) => r.requesterBookingId === booking.id && (r.status === 'PENDING' || r.status === 'COUNTERPARTY_ACCEPTED'),
    );
    if (hasOpen) {
      return { ok: false, requestId, error: { code: 'CONFLICT', message: 'You already have a pending switch request for this booking.' } };
    }

    const ts = new Date().toISOString();
    const rec: SlotSwitchRequestRecord = {
      id: `swr_${createRequestId().slice(0, 8)}`,
      requesterBookingId: booking.id,
      requesterId: actor.id,
      targetSlotId: targetSlot.id,
      counterpartyBookingId: null,
      reason,
      status: 'PENDING',
      reviewedBy: null,
      reviewNote: '',
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    };
    this.switchRequests.set(rec.id, rec);
    this.recordAudit(actor, 'switchRequests.create', 'slot_switch_requests', rec.id, `Requested switch to ${targetSlot.label}`);
    return { ok: true, requestId, data: this.toSwitchRequestDTO(rec, false) };
  }

  async cancelSwitchRequest(
    token: string,
    switchRequestId: string,
  ): Promise<ApiResult<SlotSwitchRequestDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const rec = this.switchRequests.get(switchRequestId);
    if (!rec) {
      return { ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Switch request not found.' } };
    }
    if (!isAdminRole(actor.role) && rec.requesterId !== actor.id) {
      return { ok: false, requestId, error: { code: 'FORBIDDEN', message: 'You can only cancel your own switch request.' } };
    }
    if (rec.status !== 'PENDING' && rec.status !== 'COUNTERPARTY_ACCEPTED') {
      return { ok: false, requestId, error: { code: 'CONFLICT', message: 'This switch request is already resolved.' } };
    }

    const updated: SlotSwitchRequestRecord = {
      ...rec,
      status: 'CANCELLED',
      updatedAt: new Date().toISOString(),
      version: rec.version + 1,
    };
    this.switchRequests.set(updated.id, updated);
    return { ok: true, requestId, data: this.toSwitchRequestDTO(updated, false) };
  }
}

export const DEMO_ACCOUNTS = SEED_USERS.filter((u) => u.status === 'ACTIVE').map((u) => ({
  email: u.email,
  role: u.role,
  name: u.fullName,
}));
