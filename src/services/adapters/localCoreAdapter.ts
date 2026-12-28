import { createRequestId, isValidEmail, isValidOtp, normalizeEmail } from '@/lib/validators';
import { validateEmailAddress, validatePersonName } from '../../../shared/identity';
import { IST_ZONE, isSameTimeZone, isValidTimeZone, shouldAutoUpdateTimezone } from '@/lib/datetime';
import { hasPermission, isAdminRole } from '@/lib/rbac';
import { plural } from '@/lib/plural';
import {
  generateSaturdayTemplateSlots,
  getUpcomingSaturdaysIst,
  isSaturdayIst,
  istDateMinutesToUtcIso,
} from '@/lib/scheduling';
import { validateRubric } from '@/lib/evaluations';
import { auditSeverityOf } from '../../../shared/audit-severity';
import {
  USERNAME_REQUIRED_MESSAGE,
  USERNAME_TAKEN_MESSAGE,
  formatHandle,
  normalizeUsername,
  USERNAME_CHANGE_DAYS,
  usernameTooSoonMessage,
  validateUsername,
} from '../../../shared/username';
import { pickUsernameSuggestions, usernameSuggestionPool } from '../../../shared/username-suggestions';
import { chooseInterviewer } from '../../../shared/auto-assign';
import { rangesOverlap } from '../../../shared/interviewers';
import { SLOT_BOOKED_MESSAGE, formatIstRange, validateSlotTimeEdit } from '../../../shared/slot-edit';
import { DEFAULT_PLATFORM_SETTINGS } from '@/services/schema';
import type {
  AuditEventDTO,
  BookingDTO,
  EvaluationRecord,
  HealthDTO,
  InterviewSlotRecord,
  NotificationChannel,
  NotificationRecord,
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
  ApiErrorCode,
  ApiResult,
  AuditPageDTO,
  AuditQuery,
  InviteUserResultDTO,
  UserStatusChangeDTO,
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
  RespondSwapPayload,
  TransferOwnershipPayload,
  UpdateSelfProfilePayload,
  SyncTimezonePayload,
  TimezoneSyncDTO,
  UpdateSlotPayload,
  UpdateUserRolePayload,
  UpdateUserStatusPayload,
  VerifyOtpPayload,
} from '@/services/contract';

/** Same words as the Worker (api/src/services/switch-requests.ts, api/src/routes/bookings.ts). */
const ALREADY_ANSWERED_MESSAGE = 'This request was already answered or withdrawn.';
const SWAP_CHANGED_MESSAGE = 'One of the bookings changed. Refresh and try again.';
const SWAP_WINDOW_CLOSED_NOTE = 'The swap window closed.';
const SWAP_BOOKING_CHANGED_NOTE = 'The other booking changed.';

/**
 * Mirrors assertSwappableSlots in the Worker: both slots must be OPEN or FULL (not BLOCKED) and have
 * one seat (a legacy multi-seat slot shrinks as a seat is released, so it cannot be refilled).
 */
function swapSlotRefusal(...slots: Array<InterviewSlotRecord | undefined>): string | null {
  if (slots.some((s) => !s || (s.status !== 'OPEN' && s.status !== 'FULL'))) {
    return "That slot can't be swapped right now.";
  }
  if (slots.some((s) => Number(s!.capacity) > 1)) return "This slot can't be swapped; ask an administrator.";
  return null;
}

export const isOpenSwitch = (r: SlotSwitchRequestRecord): boolean =>
  r.status === 'PENDING' || r.status === 'COUNTERPARTY_ACCEPTED';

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
    timezoneSource: 'default',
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
    timezoneSource: 'default',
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
    timezoneSource: 'default',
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
    timezoneSource: 'manual',
    lastLoginAt: null,
    username: 'ananya_v',
  },
  {
    id: 'usr_candidate_02',
    email: 'dev.patel@example.com',
    fullName: 'Dev Patel',
    role: 'CANDIDATE',
    emailVerified: false,
    status: 'INVITED',
    timezone: 'Europe/London',
    timezoneSource: 'manual',
    lastLoginAt: null,
    username: 'dev_patel',
  },
  // Has not chosen a username yet: signs in to the "Choose your username" screen (docs/USERNAMES.md).
  {
    id: 'usr_candidate_03',
    email: 'kavya.rao@example.com',
    fullName: 'Kavya Rao',
    role: 'CANDIDATE',
    emailVerified: false,
    status: 'INVITED',
    timezone: 'Asia/Kolkata',
    timezoneSource: 'default',
    lastLoginAt: null,
    username: null,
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

export function sanitizeName(raw: string): string {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

/** Switch reasons and review notes: the Worker's sanitize(value, 300) (api/src/lib/validate.ts). */
export function sanitizeNote(raw: string): string {
  return (
    String(raw ?? '')
      // eslint-disable-next-line no-control-regex -- stripping ASCII control characters is the point
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .trim()
      .slice(0, 300)
  );
}

/**
 * In-memory Local Dev Adapter used ONLY when VITE_API_MODE=local.
 * Mirrors the Worker API's RBAC and security rules for local testing.
 * Clearly flagged in the UI; does NOT send real Gmail or Calendar requests.
 */
export interface LocalBookingRecord {
  id: string;
  slotId: string;
  candidateId: string;
  interviewerId: string | null;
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

export abstract class LocalCoreAdapter {
  readonly mode = 'local' as const;
  protected users = new Map<string, UserDTO>(SEED_USERS.map((u) => [u.id, { ...u }]));
  protected challenges = new Map<string, StoredChallenge>();
  protected sessions = new Map<string, StoredSession>();
  protected lastOtpRequest = new Map<string, number>();
  protected auditEvents: AuditEventDTO[] = [];
  protected settings: PlatformSettings = {
    ...DEFAULT_PLATFORM_SETTINGS,
    defaultBreaks: DEFAULT_PLATFORM_SETTINGS.defaultBreaks.map((b) => ({ ...b })),
    defaultRubric: DEFAULT_PLATFORM_SETTINGS.defaultRubric.map((r) => ({ ...r })),
  };
  protected slots = new Map<string, InterviewSlotRecord>();
  protected bookings = new Map<string, LocalBookingRecord>();
  protected evaluations = new Map<string, EvaluationRecord>();
  protected waitlists = new Map<string, WaitlistRecord>();
  protected switchRequests = new Map<string, SlotSwitchRequestRecord>();
  protected notifications = new Map<string, NotificationRecord>();

  constructor() {
    // Seed the next upcoming Saturday (at least 48h out so booking deadlines are open in dev!)
    const nextSats = getUpcomingSaturdaysIst(2);
    const defaultSat = nextSats[1] ?? nextSats[0];
    if (defaultSat) {
      this.seedSaturdaySlotsInternal(defaultSat);
    }
    this.seedCandidateHistorySample();
    this.seedAwaitingScorecardSample();
  }

  protected seedCandidateHistorySample(): void {
    const pastSlotId = 'slt_past_sample_01';
    const ts = '2026-12-12T04:30:00.000Z';
    this.slots.set(pastSlotId, {
      id: pastSlotId,
      dateIst: '2026-12-12',
      startUtc: ts,
      endUtc: '2026-12-12T05:30:00.000Z',
      durationMin: 60,
      bufferMin: 15,
      capacity: 1,
      bookedCount: 1,
      assignedInterviewerIds: ['usr_interviewer_01'],
      slotType: 'INTERVIEW',
      label: 'Slot 1 (Prior Round)',
      status: 'BLOCKED',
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
      interviewerId: 'usr_interviewer_01',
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
      candidateFeedback:
        'Strong structured communication and clear decomposition of edge cases. Practice dynamic programming patterns before the next round.',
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
      criteriaScores: [{ criterionId: 'problem_solving', label: 'Problem Solving & Approach', score: 2, maxScore: 5 }],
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

  /** A past interview still awaiting attendance and a scorecard, so the interviewer flow is usable in dev. */
  protected seedAwaitingScorecardSample(): void {
    const upcoming = getUpcomingSaturdaysIst(1)[0]!;
    const dateIst = new Date(Date.parse(`${upcoming}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
    const startUtc = istDateMinutesToUtcIso(dateIst, 14 * 60);
    const base = { createdAt: startUtc, updatedAt: startUtc, version: 1 };
    this.slots.set('slt_past_sample_02', {
      ...base,
      id: 'slt_past_sample_02',
      dateIst,
      startUtc,
      endUtc: istDateMinutesToUtcIso(dateIst, 15 * 60),
      durationMin: 60,
      bufferMin: 15,
      capacity: 1,
      bookedCount: 1,
      assignedInterviewerIds: [],
      slotType: 'INTERVIEW',
      label: 'Slot 4 (Awaiting scorecard)',
      status: 'FULL',
      bookingDeadlineUtc: startUtc,
    });
    this.bookings.set('bkg_past_sample_02', {
      ...base,
      id: 'bkg_past_sample_02',
      slotId: 'slt_past_sample_02',
      candidateId: 'usr_candidate_02',
      interviewerId: 'usr_interviewer_01',
      status: 'CONFIRMED',
      attendance: 'PENDING',
      topicNote: 'System design and API modelling',
      cancelReason: '',
      calendarSyncStatus: 'NOT_STARTED',
      rescheduledFromId: null,
      idempotencyKey: 'seed_past_02',
    });
  }

  /** Queues a notification once per eventKey. Local mode never sends anything. */
  protected enqueue(channel: NotificationChannel, template: string, entityKey: string, recipientEmail: string): void {
    const eventKey = `${template}|${entityKey}|${recipientEmail}`;
    for (const n of this.notifications.values()) {
      if (n.eventKey === eventKey) return;
    }
    const ts = new Date().toISOString();
    const id = `ntf_${createRequestId().slice(0, 8)}`;
    this.notifications.set(id, {
      id,
      eventKey,
      channel,
      recipientEmail,
      template,
      payloadJson: '{}',
      status: 'PENDING',
      attempts: 0,
      lastError: '',
      nextRetryAt: null,
      sentAt: null,
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    });
  }

  protected notifyBooking(booking: LocalBookingRecord, template: string): void {
    const candidate = this.users.get(booking.candidateId);
    if (!candidate) return;
    this.enqueue('EMAIL', template, booking.id, candidate.email);
    this.enqueue(
      'CALENDAR',
      booking.status === 'CONFIRMED' ? 'calendar.upsert' : 'calendar.delete',
      `${booking.id}|v${booking.version}`,
      candidate.email,
    );
  }

  /** Takes a seat and creates the confirmed booking. Callers must have validated the slot. */
  protected insertConfirmedBooking(
    candidateId: string,
    slot: InterviewSlotRecord,
    opts: { topicNote: string; idempotencyKey: string; rescheduledFromId?: string },
  ): LocalBookingRecord {
    const ts = new Date().toISOString();
    const nextCount = slot.bookedCount + 1;
    this.slots.set(slot.id, {
      ...slot,
      bookedCount: nextCount,
      // As the Worker's triggers: only OPEN/FULL follow the seat count; a blocked slot stays blocked.
      status:
        slot.status === 'OPEN' || slot.status === 'FULL' ? (nextCount >= slot.capacity ? 'FULL' : 'OPEN') : slot.status,
      updatedAt: ts,
      version: slot.version + 1,
    });
    const booking: LocalBookingRecord = {
      id: `bkg_${createRequestId().slice(0, 8)}`,
      slotId: slot.id,
      candidateId,
      interviewerId: null,
      status: 'CONFIRMED',
      attendance: 'PENDING',
      topicNote: opts.topicNote,
      cancelReason: '',
      calendarSyncStatus: 'PENDING',
      rescheduledFromId: opts.rescheduledFromId ?? null,
      idempotencyKey: opts.idempotencyKey,
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    };
    this.bookings.set(booking.id, booking);
    for (const w of this.waitlists.values()) {
      if (w.candidateId === candidateId && w.targetDateIst === slot.dateIst && this.isWaitlistActive(w)) {
        this.waitlists.set(w.id, { ...w, status: 'CONVERTED', updatedAt: ts, version: w.version + 1 });
      }
    }
    // Give the new booking a free interviewer straight away, like the Worker does.
    return this.autoAssignInterviewer(booking, slot);
  }

  /**
   * Demo-mode automatic interviewer assignment. Same rule as the Worker
   * (api/src/services/auto-assign.ts), from the shared decision in shared/auto-assign.ts:
   * active, allowed to interview, free at that time, fewest upcoming interviews first.
   * Returns the booking unchanged when the setting is off or nobody is free.
   */
  protected autoAssignInterviewer(booking: LocalBookingRecord, slot: InterviewSlotRecord): LocalBookingRecord {
    if (this.settings.autoAssignInterviewers === false) return booking;

    // Other confirmed, assigned interviews with their slot times: the facts "busy" and "upcoming" need.
    const now = Date.now();
    const assigned = Array.from(this.bookings.values())
      .filter((b) => b.id !== booking.id && b.status === 'CONFIRMED' && b.interviewerId)
      .map((b) => ({ interviewerId: b.interviewerId, slot: this.slots.get(b.slotId) }));

    const people = Array.from(this.users.values())
      .filter((u) => !u.mergedIntoId)
      .map((u) => {
        const theirs = assigned.filter((a) => a.interviewerId === u.id && a.slot);
        return {
          id: u.id,
          fullName: u.fullName,
          role: u.role,
          status: u.status,
          busyAtThatTime: theirs.some((a) =>
            rangesOverlap(a.slot!.startUtc, a.slot!.endUtc, slot.startUtc, slot.endUtc),
          ),
          upcomingInterviews: theirs.filter((a) => new Date(a.slot!.endUtc).getTime() > now).length,
        };
      });

    const pick = chooseInterviewer(people, this.settings.foundersCanInterview);
    if (!pick) return booking; // nobody free: an admin assigns someone on the Bookings page

    const updated: LocalBookingRecord = { ...booking, interviewerId: pick.id, version: booking.version + 1 };
    this.bookings.set(updated.id, updated);
    const email = this.users.get(pick.id)?.email;
    if (email) this.enqueue('EMAIL', 'interviewer.assigned', `${updated.id}|v${updated.version}`, email);
    return updated;
  }

  private setSwitchStatus(
    r: SlotSwitchRequestRecord,
    patch: Partial<SlotSwitchRequestRecord>,
  ): SlotSwitchRequestRecord {
    const updated = { ...r, ...patch, updatedAt: new Date().toISOString(), version: r.version + 1 };
    this.switchRequests.set(updated.id, updated);
    return updated;
  }

  /** A swap closes at the earlier of the two slots' booking cut-offs; admin requests never expire. */
  private swapExpiresAt(r: SlotSwitchRequestRecord): string | null {
    if (!r.counterpartyBookingId) return null;
    const own = this.slots.get(this.bookings.get(r.requesterBookingId)?.slotId ?? '')?.bookingDeadlineUtc;
    const target = this.slots.get(r.targetSlotId ?? '')?.bookingDeadlineUtc;
    const deadlines = [own, target].filter((d): d is string => !!d);
    return deadlines.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  }

  /** Records open swaps past their window as EXPIRED. Run before reading or changing switch requests. */
  protected expireLapsedSwaps(): void {
    for (const r of this.switchRequests.values()) {
      const expiresAt = isOpenSwitch(r) ? this.swapExpiresAt(r) : null;
      if (expiresAt && Date.now() > Date.parse(expiresAt)) {
        this.setSwitchStatus(r, { status: 'EXPIRED', reviewNote: SWAP_WINDOW_CLOSED_NOTE });
      }
    }
  }

  /**
   * A booking that is cancelled, moved or finished closes every open request involving it: its own
   * become CANCELLED, swaps asked of it EXPIRED (api/src/services/switch-requests.ts).
   */
  protected closeOpenRequests(bookingId: string): void {
    this.expireLapsedSwaps();
    for (const r of this.switchRequests.values()) {
      if (!isOpenSwitch(r)) continue;
      if (r.requesterBookingId === bookingId) this.setSwitchStatus(r, { status: 'CANCELLED' });
      else if (r.counterpartyBookingId === bookingId) {
        this.setSwitchStatus(r, { status: 'EXPIRED', reviewNote: SWAP_BOOKING_CHANGED_NOTE });
      }
    }
  }

  /** Ends a confirmed booking, frees its seat and closes switch requests that depended on it. */
  protected closeBooking(
    booking: LocalBookingRecord,
    status: 'CANCELLED' | 'RESCHEDULED',
    reason: string,
  ): LocalBookingRecord {
    const ts = new Date().toISOString();
    const closed: LocalBookingRecord = {
      ...booking,
      status,
      cancelReason: reason,
      updatedAt: ts,
      version: booking.version + 1,
    };
    this.bookings.set(closed.id, closed);
    const slot = this.slots.get(booking.slotId);
    if (slot) {
      const nextCount = Math.max(0, slot.bookedCount - 1);
      // A legacy multi-seat slot gives up the released seat (mirrors migration 0013's trigger).
      const capacity = slot.capacity > 1 ? Math.max(1, nextCount) : slot.capacity;
      let status = slot.status;
      if (status === 'OPEN' || status === 'FULL') status = nextCount >= capacity ? 'FULL' : 'OPEN';
      this.slots.set(slot.id, {
        ...slot,
        capacity,
        bookedCount: nextCount,
        status,
        updatedAt: ts,
        version: slot.version + 1,
      });
    }
    this.closeOpenRequests(booking.id);
    return closed;
  }

  protected moveBooking(
    oldBooking: LocalBookingRecord,
    newSlot: InterviewSlotRecord,
    reason: string,
    idempotencyKey: string,
  ): LocalBookingRecord {
    const closed = this.closeBooking(oldBooking, 'RESCHEDULED', reason);
    const moved = this.insertConfirmedBooking(oldBooking.candidateId, newSlot, {
      topicNote: oldBooking.topicNote,
      idempotencyKey,
      rescheduledFromId: oldBooking.id,
    });
    const candidate = this.users.get(closed.candidateId);
    if (candidate) {
      this.enqueue('CALENDAR', 'calendar.delete', `${closed.id}|v${closed.version}`, candidate.email);
    }
    this.notifyBooking(moved, 'booking.rescheduled');
    return moved;
  }

  /** Confirmed interviews still ahead. A finished one awaiting paperwork must not block the next. */
  protected activeBookingCount(candidateId: string): number {
    const now = new Date().toISOString();
    return Array.from(this.bookings.values()).filter(
      (b) =>
        b.candidateId === candidateId && b.status === 'CONFIRMED' && (this.slots.get(b.slotId)?.endUtc ?? '') > now,
    ).length;
  }

  /** An unanswered offer stops counting as active once it expires. */
  protected waitlistStatus(w: WaitlistRecord): WaitlistRecord['status'] {
    const expired = w.status === 'OFFERED' && w.offerExpiresAt !== null && Date.parse(w.offerExpiresAt) < Date.now();
    return expired ? 'EXPIRED' : w.status;
  }

  protected isWaitlistActive(w: WaitlistRecord): boolean {
    const status = this.waitlistStatus(w);
    return status === 'WAITING' || status === 'OFFERED';
  }

  /** Live place in the queue, so it moves up when someone ahead leaves. */
  protected waitlistPosition(w: WaitlistRecord): number {
    if (!this.isWaitlistActive(w)) return w.position;
    return Array.from(this.waitlists.values()).filter(
      (o) => o.targetDateIst === w.targetDateIst && this.isWaitlistActive(o) && o.position <= w.position,
    ).length;
  }

  protected toWaitlistDTO(w: WaitlistRecord, includeCandidateName: boolean): WaitlistDTO {
    const slot = w.preferredSlotId ? this.slots.get(w.preferredSlotId) : undefined;
    const user = this.users.get(w.candidateId);
    return {
      id: w.id,
      candidateId: w.candidateId,
      ...(includeCandidateName && user ? { candidateName: user.fullName } : {}),
      targetDateIst: w.targetDateIst,
      preferredSlotId: w.preferredSlotId,
      preferredSlotLabel: slot ? `${slot.dateIst} · ${slot.label}` : null,
      status: this.waitlistStatus(w),
      position: this.waitlistPosition(w),
      offerExpiresAt: w.offerExpiresAt,
      createdAt: w.createdAt,
    };
  }

  /** Mirrors the Worker: only the requester and admins receive the requester's ids. */
  protected toSwitchRequestDTO(
    r: SlotSwitchRequestRecord,
    viewer: UserDTO,
    includeRequesterName = false,
  ): SlotSwitchRequestDTO {
    const reqBooking = this.bookings.get(r.requesterBookingId);
    const curSlot = reqBooking ? this.slots.get(reqBooking.slotId) : undefined;
    const targetSlot = r.targetSlotId ? this.slots.get(r.targetSlotId) : undefined;
    const user = this.users.get(r.requesterId);
    const asked = r.counterpartyBookingId ? this.bookings.get(r.counterpartyBookingId) : undefined;
    const counterparty = asked && this.users.get(asked.candidateId);
    const showRequester = viewer.id === r.requesterId || isAdminRole(viewer.role);
    return {
      id: r.id,
      requesterBookingId: showRequester ? r.requesterBookingId : '',
      requesterId: showRequester ? r.requesterId : '',
      ...(includeRequesterName && user ? { requesterName: user.fullName } : {}),
      currentSlotLabel: curSlot ? `${curSlot.dateIst} · ${curSlot.label}` : '',
      targetSlotId: r.targetSlotId,
      targetSlotLabel: targetSlot ? `${targetSlot.dateIst} · ${targetSlot.label}` : null,
      currentSlotStartUtc: curSlot?.startUtc ?? null,
      currentSlotEndUtc: curSlot?.endUtc ?? null,
      targetSlotStartUtc: targetSlot?.startUtc ?? null,
      targetSlotEndUtc: targetSlot?.endUtc ?? null,
      reason: r.reason,
      status: r.status,
      reviewNote: r.reviewNote,
      createdAt: r.createdAt,
      kind: r.counterpartyBookingId ? 'SWAP' : 'ADMIN',
      counterpartyBookingId: r.counterpartyBookingId,
      // Staff (the admin list) see real names plus usernames; candidates only the @username (docs/USERNAMES.md).
      counterpartyName: r.counterpartyBookingId
        ? includeRequesterName
          ? (counterparty?.fullName ?? '')
          : formatHandle(counterparty?.username)
        : null,
      ...(includeRequesterName
        ? {
            requesterUsername: user?.username ?? null,
            counterpartyUsername: r.counterpartyBookingId ? (counterparty?.username ?? null) : null,
          }
        : {}),
      requesterShortName: formatHandle(user?.username),
      expiresAt: this.swapExpiresAt(r),
    };
  }

  protected seedSaturdaySlotsInternal(dateIst: string): InterviewSlotRecord[] {
    const generated = generateSaturdayTemplateSlots({
      dateIst,
      windowStartHourIst: this.settings.windowStartHourIst,
      windowEndHourIst: this.settings.windowEndHourIst,
      durationMin: this.settings.defaultDurationMin,
      bufferMin: this.settings.bufferMinutes,
      breaks: this.settings.defaultBreaks,
      capacity: 1, // one seat, whatever an old stored setting says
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

  protected toSlotDTO(slot: InterviewSlotRecord, viewerId: string): SlotDTO {
    // Mirrors api/src/routes/slots.ts: earliest confirmed booking names the slot, by @username only.
    const holders = Array.from(this.bookings.values())
      .filter((b) => b.slotId === slot.id && b.status === 'CONFIRMED')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const holder = slot.slotType === 'BREAK' ? undefined : holders[0];
    const who = holder && this.users.get(holder.candidateId);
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
      holderName: holder ? formatHandle(who?.username) : null,
      heldByMe: holders.some((b) => b.candidateId === viewerId),
    };
  }

  protected toBookingDTO(booking: LocalBookingRecord, includeCandidateInfo: boolean): BookingDTO {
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
        ? {
            candidateName: candidate.fullName,
            candidateEmail: candidate.email,
            interviewerId: booking.interviewerId,
            interviewerName: booking.interviewerId ? (this.users.get(booking.interviewerId)?.fullName ?? null) : null,
          }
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

  protected findUserByEmail(email: string): UserDTO | undefined {
    const normalized = normalizeEmail(email);
    for (const user of this.users.values()) {
      if (user.email === normalized) return user;
    }
    return undefined;
  }

  protected resolveActor(token: string): UserDTO | null {
    if (!token) return null;
    const session = this.sessions.get(token);
    if (!session || session.expiresAt < Date.now()) {
      if (session) this.sessions.delete(token);
      return null;
    }
    const user = this.users.get(session.userId);
    if (!user || user.status !== 'ACTIVE') return null;
    return this.withUsernameClock(user);
  }

  /**
   * Like toUserDTO in the Worker: username is null until chosen, and usernameChangeableAt (stored as the
   * date 30 days after the last change) reads null once that date has passed.
   */
  protected withUsernameClock(user: UserDTO): UserDTO {
    user.username ??= null;
    const until = user.usernameChangeableAt;
    user.usernameChangeableAt = until && Date.parse(until) > Date.now() ? until : null;
    return user;
  }

  /**
   * Mirrors requireUsername in api/src/routes/bookings.ts: a candidate chooses a username before booking,
   * rescheduling, joining a waiting list or asking for a switch. Staff are never stopped.
   */
  protected usernameRefusal(actor: UserDTO, requestId: string): ApiResult<never> | null {
    if (actor.role !== 'CANDIDATE' || actor.username) return null;
    return { ok: false, requestId, error: { code: 'USERNAME_REQUIRED', message: USERNAME_REQUIRED_MESSAGE } };
  }

  /** Ends every session of a user; returns how many there were. */
  protected revokeUserSessions(userId: string): number {
    let n = 0;
    for (const [token, sess] of this.sessions.entries()) {
      if (sess.userId === userId) {
        this.sessions.delete(token);
        n += 1;
      }
    }
    return n;
  }

  protected countActiveFounders(): number {
    let count = 0;
    for (const user of this.users.values()) {
      if (user.role === 'FOUNDER' && user.status === 'ACTIVE') count += 1;
    }
    return count;
  }

  protected recordAudit(
    actor: UserDTO,
    action: string,
    entityType: string,
    entityId: string,
    summary: string,
    diff: Record<string, unknown> = {},
  ): void {
    const id = `aud_${createRequestId().slice(0, 8)}`;
    this.auditEvents.unshift({
      id,
      timestampUtc: new Date().toISOString(),
      actorId: actor.id,
      actorRole: actor.role,
      action,
      entityType,
      entityId,
      summary,
      severity: auditSeverityOf(action),
    });
    this.auditDiffs.set(id, diff);
    if (this.auditEvents.length > 200) {
      for (const dropped of this.auditEvents.splice(200)) this.auditDiffs.delete(dropped.id);
    }
  }

  /** Before/after details of audit entries (the Worker keeps them in audit_logs.diff_sanitized). */
  protected auditDiffs = new Map<string, Record<string, unknown>>();
  /** Last invite email per address, for the 60 s resend cool-down (mirrors the Worker). */
  protected lastInviteSent = new Map<string, number>();

  /** Mirrors assertCanChange in api/src/routes/users.ts (same order, same messages). */
  protected checkModifyTarget(
    actor: UserDTO,
    target: UserDTO | undefined,
    nextRole?: Role,
    nextStatus?: UserStatus,
  ): Extract<ApiResult<never>, { ok: false }> | null {
    const requestId = createRequestId();
    const deny = (code: 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT', message: string) => ({
      ok: false as const,
      requestId,
      error: { code, message },
    });
    if (!hasPermission(actor.role, 'users.manage'))
      return deny('FORBIDDEN', 'You do not have permission for this action.');
    if (!target) return deny('NOT_FOUND', 'User not found.');
    if (target.role === 'FOUNDER' && actor.role !== 'FOUNDER') {
      return deny('FORBIDDEN', 'Only a Founder can change a Founder account.');
    }
    const losesFounder =
      (nextRole !== undefined && nextRole !== 'FOUNDER') || (nextStatus !== undefined && nextStatus === 'SUSPENDED');
    if (losesFounder && target.role === 'FOUNDER' && target.status === 'ACTIVE' && this.countActiveFounders() <= 1) {
      return deny('CONFLICT', 'This is the only active Founder. Transfer ownership or add another Founder first.');
    }
    if (target.id === actor.id) {
      if (nextStatus !== undefined) {
        return deny('FORBIDDEN', 'You cannot change your own account status. Ask another administrator.');
      }
      if (nextRole !== undefined)
        return deny('FORBIDDEN', 'You cannot change your own role. Ask another administrator.');
    }
    if (nextRole === 'FOUNDER' && actor.role !== 'FOUNDER') {
      return deny('FORBIDDEN', 'Only a Founder can promote to Founder.');
    }
    return null;
  }

  protected existsMessage(u: UserDTO): string {
    const status = { ACTIVE: 'active', INVITED: 'invited', SUSPENDED: 'suspended' }[u.status];
    const role = { FOUNDER: 'Founder', CO_FOUNDER: 'Co-Founder', INTERVIEWER: 'Interviewer', CANDIDATE: 'Candidate' }[
      u.role
    ];
    return `${u.email} already has an account (${status} ${role}).`;
  }

  /** Queues another invite email unless one went out in the last minute. Returns an error message or null. */
  protected resendInviteTo(actor: UserDTO, user: UserDTO): string | null {
    const last = this.lastInviteSent.get(user.email);
    if (last && Date.now() - last < 60_000) {
      return `An invite was sent to ${user.email} less than a minute ago. Try again shortly.`;
    }
    this.lastInviteSent.set(user.email, Date.now());
    this.enqueue('EMAIL', 'user.invited', `${user.id}|${Date.now()}`, user.email);
    this.recordAudit(actor, 'users.resendInvite', 'user', user.id, `Re-sent the invite to ${user.email}`, {
      email: user.email,
    });
    return null;
  }

  /** Creates an INVITED account from already-validated values. */
  protected createInvitedUser(
    actor: UserDTO,
    email: string,
    fullName: string,
    role: Role,
    timezone: string,
    bulk = false,
  ) {
    const user: UserDTO = {
      id: `usr_${createRequestId().slice(0, 8)}`,
      email,
      fullName,
      role,
      emailVerified: false,
      status: 'INVITED',
      timezone,
      timezoneSource: 'default',
      lastLoginAt: null,
      createdAt: new Date().toISOString(),
    };
    this.users.set(user.id, user);
    this.lastInviteSent.set(email, Date.now());
    this.enqueue('EMAIL', 'user.invited', user.id, user.email);
    this.recordAudit(actor, 'users.invite', 'user', user.id, `Invited ${email} as ${role}${bulk ? ' (bulk)' : ''}`, {
      after: { email, fullName, role, status: 'INVITED' },
    });
    return user;
  }

  /** Confirmed bookings still ahead where the user is the candidate or the interviewer. */
  protected upcomingBookingCount(userId: string): number {
    const now = Date.now();
    let n = 0;
    for (const b of this.bookings.values()) {
      if (b.status !== 'CONFIRMED' || (b.candidateId !== userId && b.interviewerId !== userId)) continue;
      const slot = this.slots.get(b.slotId);
      if (slot && Date.parse(slot.startUtc) > now) n += 1;
    }
    return n;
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
    const canSelfRegister = !existing && this.settings.registrationMode === 'OPEN_SELF_SIGNUP';
    if (!canSelfRegister && (!existing || existing.status === 'SUSPENDED')) {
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

    const existing = this.findUserByEmail(email);
    const user: UserDTO | undefined =
      existing ??
      (this.settings.registrationMode === 'OPEN_SELF_SIGNUP'
        ? {
            id: `usr_${createRequestId().slice(0, 8)}`,
            email,
            fullName: sanitizeName(email.split('@')[0] ?? email),
            role: 'CANDIDATE',
            emailVerified: true,
            status: 'ACTIVE',
            timezone: IST_ZONE,
            timezoneSource: 'default',
            lastLoginAt: null,
          }
        : undefined);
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
      // Like the Worker, sign-in never changes the zone; the app syncs it afterwards (syncTimezone).
      lastLoginAt: new Date().toISOString(),
    };
    this.users.set(updatedUser.id, this.withUsernameClock(updatedUser));

    const token = generateSessionToken();
    const ttl =
      updatedUser.role === 'FOUNDER' || updatedUser.role === 'CO_FOUNDER' ? SESSION_TTL_ADMIN_MS : SESSION_TTL_USER_MS;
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

    const search = (filters?.search ?? '').trim().toLowerCase().replace(/^@/, '');
    const list = Array.from(this.users.values())
      .filter((u) => {
        if (filters?.role && filters.role !== 'ALL' && u.role !== filters.role) return false;
        if (filters?.status && filters.status !== 'ALL' && u.status !== filters.status) return false;
        if (search && ![u.email, u.fullName, u.username ?? ''].some((v) => v.toLowerCase().includes(search))) {
          return false;
        }
        return true;
      })
      .map((u) => ({ ...u }));

    return { ok: true, requestId, data: list };
  }

  async inviteUser(token: string, payload: InviteUserPayload): Promise<ApiResult<InviteUserResultDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    const failWith = (code: ApiErrorCode, message: string) => ({
      ok: false as const,
      requestId,
      error: { code, message },
    });
    if (!actor) return failWith('UNAUTHORIZED', 'Authentication required.');
    if (!hasPermission(actor.role, 'users.manage')) {
      return failWith('FORBIDDEN', 'You do not have permission to invite users.');
    }

    const email = validateEmailAddress(payload.email);
    if (!email.ok) return failWith('VALIDATION_ERROR', email.message);
    const fullName = validatePersonName(payload.fullName, 'Full name');
    if (!fullName.ok) return failWith('VALIDATION_ERROR', fullName.message);
    if (!VALID_ROLES.includes(payload.role)) return failWith('VALIDATION_ERROR', 'Choose a role.');
    if (actor.role === 'CO_FOUNDER' && payload.role === 'FOUNDER') {
      return failWith('FORBIDDEN', 'Only a Founder can invite another Founder.');
    }
    const timezone = payload.timezone || IST_ZONE;
    if (!isValidTimeZone(timezone)) {
      return failWith('VALIDATION_ERROR', 'Timezone must be a valid IANA zone, e.g. Asia/Kolkata.');
    }

    const existing = this.findUserByEmail(email.value);
    if (existing) {
      if (existing.status !== 'INVITED' || (existing.role === 'FOUNDER' && actor.role !== 'FOUNDER')) {
        return failWith('CONFLICT', this.existsMessage(existing));
      }
      const refused = this.resendInviteTo(actor, existing);
      if (refused) return failWith('RATE_LIMITED', refused);
      return { ok: true, requestId, data: { ...existing, inviteResent: true } };
    }

    const user = this.createInvitedUser(actor, email.value, fullName.value, payload.role, timezone);
    return { ok: true, requestId, data: { ...user } };
  }

  async updateUserRole(token: string, payload: UpdateUserRolePayload): Promise<ApiResult<UserDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    if (!VALID_ROLES.includes(payload.role)) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Invalid role.' } };
    }

    const target = this.users.get(payload.userId);
    const denied = this.checkModifyTarget(actor, target, payload.role, undefined);
    if (denied) return denied;
    if (target!.role === payload.role) return { ok: true, requestId, data: { ...target! } };

    const updated: UserDTO = { ...target!, role: payload.role };
    this.users.set(updated.id, updated);
    this.recordAudit(
      actor,
      'users.updateRole',
      'user',
      updated.id,
      `Changed ${updated.email} role from ${target!.role} to ${payload.role}`,
      { before: { role: target!.role }, after: { role: payload.role } },
    );
    return { ok: true, requestId, data: { ...updated } };
  }

  async updateUserStatus(token: string, payload: UpdateUserStatusPayload): Promise<ApiResult<UserStatusChangeDTO>> {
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

    const neverSignedIn = !target!.lastLoginAt && !target!.emailVerified;
    const nextStatus: UserStatus =
      payload.status === 'ACTIVE' && target!.status === 'SUSPENDED' && neverSignedIn ? 'INVITED' : payload.status;
    const upcomingBookings = this.upcomingBookingCount(target!.id);
    if (target!.status === nextStatus || (payload.status === 'ACTIVE' && target!.status === 'INVITED')) {
      return { ok: true, requestId, data: { ...target!, upcomingBookings, sessionsRevoked: 0 } };
    }

    const updated: UserDTO = { ...target!, status: nextStatus };
    this.users.set(updated.id, updated);
    const sessionsRevoked = nextStatus === 'SUSPENDED' ? this.revokeUserSessions(updated.id) : 0;

    this.recordAudit(
      actor,
      'users.updateStatus',
      'user',
      updated.id,
      `Changed ${updated.email} status to ${nextStatus}`,
      {
        before: { status: target!.status },
        after: { status: nextStatus },
        sessionsRevoked,
        upcomingBookings,
      },
    );
    return { ok: true, requestId, data: { ...updated, upcomingBookings, sessionsRevoked } };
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

  async updateSelfProfile(token: string, payload: UpdateSelfProfilePayload): Promise<ApiResult<UserDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }

    const name = validatePersonName(payload.fullName, 'Full name');
    if (!name.ok) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: name.message } };
    }
    const timezone = sanitizeName(payload.timezone);
    if (timezone && !isValidTimeZone(timezone)) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Timezone must be a valid IANA zone, e.g. Asia/Kolkata.' },
      };
    }

    // Explicitly allowlist editable fields ONLY Ã¢â‚¬â€ blocks mass-assignment of role/status/id/emailVerified.
    // A zone the person picks (different from the stored one) is theirs: never auto-replaced afterwards.
    const changedZone = Boolean(timezone) && !isSameTimeZone(timezone, actor.timezone);
    const updated: UserDTO = {
      ...actor,
      fullName: name.value,
      timezone: timezone || actor.timezone,
      ...(changedZone ? { timezoneSource: 'manual' as const } : {}),
    };
    this.users.set(updated.id, updated);
    this.recordAudit(actor, 'profile.updateSelf', 'user', actor.id, 'Updated own profile details', {
      before: { fullName: actor.fullName, timezone: actor.timezone },
      after: { fullName: updated.fullName, timezone: updated.timezone },
    });

    return { ok: true, requestId, data: { ...updated } };
  }

  async syncTimezone(token: string, payload: SyncTimezonePayload): Promise<ApiResult<TimezoneSyncDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const timezone = typeof payload?.timezone === 'string' ? payload.timezone.trim() : '';
    if (!isValidTimeZone(timezone)) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Timezone must be a valid IANA zone, e.g. Asia/Kolkata.' },
      };
    }
    if (!shouldAutoUpdateTimezone(actor.timezoneSource, actor.timezone, timezone)) {
      return { ok: true, requestId, data: { user: { ...actor }, applied: false } };
    }
    const updated: UserDTO = { ...actor, timezone, timezoneSource: 'auto' };
    this.users.set(updated.id, updated);
    this.recordAudit(actor, 'profile.timezoneAuto', 'user', actor.id, 'Time zone set from the browser', {
      before: { timezone: actor.timezone },
      after: { timezone },
    });
    return { ok: true, requestId, data: { user: { ...updated }, applied: true } };
  }

  /** Mirrors GET /api/me/username/suggestions (api/src/routes/me.ts): six ideas, none taken in any casing. */
  async suggestUsernames(token: string): Promise<ApiResult<{ suggestions: string[] }>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const taken = new Set<string>();
    for (const u of this.users.values()) if (u.username) taken.add(u.username.toLowerCase());
    const suggestions = pickUsernameSuggestions(usernameSuggestionPool(actor.fullName), taken);
    return { ok: true, requestId, data: { suggestions } };
  }

  /** Mirrors PUT /api/me/username (api/src/routes/me.ts): same rules, same messages. */
  async setUsername(token: string, raw: string): Promise<ApiResult<UserDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const refuse = (code: ApiErrorCode, message: string): ApiResult<UserDTO> => ({
      ok: false,
      requestId,
      error: { code, message },
    });
    const invalid = validateUsername(typeof raw === 'string' ? raw : '', actor.username);
    if (invalid) return refuse('VALIDATION_ERROR', invalid);
    const username = normalizeUsername(raw);
    const previous = actor.username ?? null;
    if (previous === username) return { ok: true, requestId, data: { ...actor } };

    // Changing only the casing is always allowed and does not start the 30-day clock.
    const isChange = previous !== null && previous.toLowerCase() !== username.toLowerCase();
    if (isChange && actor.usernameChangeableAt) {
      return refuse('CONFLICT', usernameTooSoonMessage(actor.usernameChangeableAt));
    }
    const lower = username.toLowerCase();
    for (const other of this.users.values()) {
      if (other.id !== actor.id && other.username?.toLowerCase() === lower) {
        return refuse('CONFLICT', USERNAME_TAKEN_MESSAGE);
      }
    }

    const now = new Date();
    const updated: UserDTO = {
      ...actor,
      username,
      // Stored as the date the next change is allowed.
      ...(isChange
        ? { usernameChangeableAt: new Date(now.getTime() + USERNAME_CHANGE_DAYS * 86_400_000).toISOString() }
        : {}),
      updatedAt: now.toISOString(),
    };
    this.users.set(updated.id, updated);
    this.recordAudit(
      actor,
      'profile.usernameSet',
      'user',
      actor.id,
      previous ? `Changed username to @${username}` : `Chose username @${username}`,
      { before: { username: previous }, after: { username } },
    );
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

  /** Same filters as GET /api/users/audit (api/src/services/audit-query.ts); cursor = offset. */
  async searchAudit(token: string, query: AuditQuery): Promise<ApiResult<AuditPageDTO>> {
    const all = await this.listIdentityAudit(token);
    if (!all.ok) return all;
    const from = query.from ? `${query.from}T00:00:00.000Z` : null;
    const to = query.to ? `${query.to}T23:59:59.999Z` : null;
    // One action, a prefix ending in '.', or a comma list of either (matches any).
    const actions = (query.action ?? '')
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean);
    const matches = all.data.filter(
      (e) =>
        (!query.severity?.length || query.severity.includes(e.severity ?? auditSeverityOf(e.action))) &&
        (!actions.length || actions.some((a) => (a.endsWith('.') ? e.action.startsWith(a) : e.action === a))) &&
        (!query.actorId || e.actorId === query.actorId) &&
        (!query.entityType || e.entityType === query.entityType) &&
        (!from || e.timestampUtc >= from) &&
        (!to || e.timestampUtc <= to),
    );
    const offset = Number(query.cursor ?? 0) || 0;
    const limit = query.limit ?? 200;
    const items = matches.slice(offset, offset + limit);
    const nextCursor = offset + limit < matches.length ? String(offset + limit) : null;
    return { ok: true, requestId: all.requestId, data: { items, nextCursor } };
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

  async updateSettings(token: string, patch: Partial<PlatformSettings>): Promise<ApiResult<PlatformSettings>> {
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
        error: { code: 'VALIDATION_ERROR', message: 'End hour must be greater than start hour (0Ã¢â‚¬â€œ24 IST).' },
      };
    }
    if (patch.defaultDurationMin !== undefined && patch.defaultDurationMin !== 45 && patch.defaultDurationMin !== 60) {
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
    if (patch.defaultCapacityPerSlot !== undefined && patch.defaultCapacityPerSlot !== 1) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Each slot seats one candidate.' },
      };
    }

    const rubricError = patch.defaultRubric ? validateRubric(patch.defaultRubric) : null;
    if (rubricError) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: rubricError } };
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
      ...(patch.foundersCanInterview !== undefined
        ? { foundersCanInterview: Boolean(patch.foundersCanInterview) }
        : {}),
      ...(patch.autoAssignInterviewers !== undefined
        ? { autoAssignInterviewers: Boolean(patch.autoAssignInterviewers) }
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

    if (patch.defaultRubric !== undefined) {
      this.settings.defaultRubric = patch.defaultRubric.map((r) => ({
        id: r.id,
        label: sanitizeName(r.label),
        maxScore: Math.round(r.maxScore),
      }));
    }

    this.recordAudit(actor, 'settings.update', 'system_settings', 'global', 'Updated scheduling settings');
    return this.getSettings(token);
  }

  async listSlots(token: string, dateIst?: string): Promise<ApiResult<SlotDTO[]>> {
    const requestId = createRequestId();
    const viewer = this.resolveActor(token);
    if (!viewer) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const list = Array.from(this.slots.values())
      .filter((s) => s.status !== 'CANCELLED' && (!dateIst || s.dateIst === dateIst))
      .sort((a, b) => a.startUtc.localeCompare(b.startUtc))
      .map((s) => this.toSlotDTO(s, viewer.id));
    return { ok: true, requestId, data: list };
  }

  async generateSaturdaySlots(token: string, payload: GenerateSaturdaySlotsPayload): Promise<ApiResult<SlotDTO[]>> {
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

    const existing = Array.from(this.slots.values()).filter(
      (s) => s.dateIst === payload.dateIst && s.status !== 'CANCELLED',
    );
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

    // Slots that past bookings point at are retired rather than deleted, so history keeps its dates.
    const referenced = new Set(Array.from(this.bookings.values(), (b) => b.slotId));
    for (const s of existing) {
      if (referenced.has(s.id)) {
        this.slots.set(s.id, { ...s, status: 'CANCELLED', version: s.version + 1 });
      } else {
        this.slots.delete(s.id);
      }
    }

    const created = this.seedSaturdaySlotsInternal(payload.dateIst);
    this.recordAudit(
      actor,
      'slots.generateSaturday',
      'interview_slots',
      payload.dateIst,
      `Generated ${plural(created.length, 'template slot')} (with breaks) for ${payload.dateIst}`,
    );
    return { ok: true, requestId, data: created.map((s) => this.toSlotDTO(s, actor.id)) };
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

    // Time edit (mirrors api/src/routes/slots.ts editSlotTime; rules live in shared/slot-edit.ts).
    if (payload.startMinuteIst !== undefined || payload.durationMin !== undefined) {
      if (payload.status !== undefined || payload.capacity !== undefined || payload.label !== undefined) {
        return {
          ok: false,
          requestId,
          error: {
            code: 'VALIDATION_ERROR',
            message: "Change a slot's time on its own, separately from other settings.",
          },
        };
      }
      if (slot.status === 'CANCELLED') {
        return {
          ok: false,
          requestId,
          error: { code: 'CONFLICT', message: 'This slot was cancelled, so it cannot be edited.' },
        };
      }
      if (slot.bookedCount > 0) {
        return { ok: false, requestId, error: { code: 'CONFLICT', message: SLOT_BOOKED_MESSAGE } };
      }
      const edit = validateSlotTimeEdit({
        slot,
        startMinuteIst: payload.startMinuteIst,
        durationMin: payload.durationMin,
        others: Array.from(this.slots.values()).filter((s) => s.dateIst === slot.dateIst && s.status !== 'CANCELLED'),
      });
      if (!edit.ok) {
        return { ok: false, requestId, error: { code: edit.code, message: edit.message } };
      }
      const hours = this.settings.bookingDeadlineHours;
      const moved: InterviewSlotRecord = {
        ...slot,
        startUtc: edit.startUtc,
        endUtc: edit.endUtc,
        durationMin: slot.slotType === 'BREAK' ? slot.durationMin : edit.durationMin === 45 ? 45 : 60, // a break keeps its column (see shared/slot-edit.ts)
        bookingDeadlineUtc:
          slot.slotType === 'BREAK'
            ? edit.startUtc
            : new Date(new Date(edit.startUtc).getTime() - hours * 3_600_000).toISOString(),
        updatedAt: new Date().toISOString(),
        version: slot.version + 1,
      };
      this.slots.set(moved.id, moved);
      this.recordAudit(
        actor,
        'slots.update',
        'interview_slots',
        moved.id,
        `Moved ${moved.label} to ${formatIstRange(moved.startUtc, moved.endUtc)}`,
      );
      return { ok: true, requestId, data: this.toSlotDTO(moved, actor.id) };
    }

    if (payload.status === 'CANCELLED' && slot.bookedCount > 0) {
      return {
        ok: false,
        requestId,
        error: { code: 'CONFLICT', message: 'Cancel or move the bookings in this slot first.' },
      };
    }
    const nextCap = payload.capacity ?? slot.capacity;
    if (slot.slotType === 'INTERVIEW' && payload.capacity !== undefined && payload.capacity !== 1) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Each slot seats one candidate.' },
      };
    }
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
    this.recordAudit(
      actor,
      'slots.update',
      'interview_slots',
      updated.id,
      `Updated ${updated.label} (${updated.status})`,
    );
    return { ok: true, requestId, data: this.toSlotDTO(updated, actor.id) };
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
    const noUsername = this.usernameRefusal(actor, requestId);
    if (noUsername) return noUsername;
    const idemKey = String(payload.idempotencyKey || '').trim();
    if (!idemKey) {
      return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: 'Missing idempotency key.' } };
    }

    // Synchronous critical section: no awaits until the booking is recorded.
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

    if (this.activeBookingCount(actor.id) >= this.settings.maxActiveBookingsPerCandidate) {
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

    const booking = this.insertConfirmedBooking(actor.id, slot, {
      topicNote: sanitizeName(payload.topicNote ?? '').slice(0, 300),
      idempotencyKey: idemKey,
    });
    this.notifyBooking(booking, 'booking.confirmed');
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
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Please provide a cancellation reason (at least 3 characters).' },
      };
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
      return {
        ok: false,
        requestId,
        error: { code: 'CONFLICT', message: 'Only confirmed bookings can be cancelled.' },
      };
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

    const updatedBooking = this.closeBooking(booking, 'CANCELLED', reason);
    this.notifyBooking(updatedBooking, 'booking.cancelled');
    this.recordAudit(actor, 'bookings.cancel', 'bookings', updatedBooking.id, `Cancelled booking: ${reason}`);
    return { ok: true, requestId, data: this.toBookingDTO(updatedBooking, admin) };
  }

  async rescheduleBooking(token: string, payload: RescheduleBookingPayload): Promise<ApiResult<BookingDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    const noUsername = this.usernameRefusal(actor, requestId);
    if (noUsername) return noUsername;
    const reason = sanitizeName(payload.reason);
    if (reason.length < 3) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Please provide a reschedule reason.' },
      };
    }

    const oldBooking = this.bookings.get(payload.bookingId);
    if (!oldBooking) {
      return { ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Booking not found.' } };
    }
    const admin = isAdminRole(actor.role);
    if (!admin && oldBooking.candidateId !== actor.id) {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'You can only reschedule your own booking.' },
      };
    }
    const repeated = Array.from(this.bookings.values()).find(
      (b) => b.rescheduledFromId === oldBooking.id && b.idempotencyKey === payload.idempotencyKey,
    );
    if (repeated) return { ok: true, requestId, data: this.toBookingDTO(repeated, admin) };
    if (oldBooking.status !== 'CONFIRMED') {
      return {
        ok: false,
        requestId,
        error: { code: 'CONFLICT', message: 'Only confirmed bookings can be rescheduled.' },
      };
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
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Choose a different available slot.' },
      };
    }
    if (newSlot.slotType === 'BREAK' || newSlot.status !== 'OPEN' || newSlot.bookedCount >= newSlot.capacity) {
      return { ok: false, requestId, error: { code: 'SLOT_FULL', message: 'Target slot is unavailable.' } };
    }
    if (Date.now() > new Date(newSlot.bookingDeadlineUtc).getTime()) {
      return {
        ok: false,
        requestId,
        error: { code: 'CUTOFF_PASSED', message: 'Target slot booking deadline has passed.' },
      };
    }

    const newBooking = this.moveBooking(oldBooking, newSlot, reason, payload.idempotencyKey);
    this.recordAudit(
      actor,
      'bookings.reschedule',
      'bookings',
      newBooking.id,
      `Rescheduled from ${oldBooking.id} to ${newSlot.label}`,
    );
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
    const noUsername = this.usernameRefusal(actor, requestId);
    if (noUsername) return noUsername;
    if (!isSaturdayIst(payload.targetDateIst)) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Waiting lists are only available for Saturdays.' },
      };
    }

    const active = Array.from(this.waitlists.values()).filter(
      (w) => w.targetDateIst === payload.targetDateIst && this.isWaitlistActive(w),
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
      position: active.reduce((max, w) => Math.max(max, w.position), 0) + 1,
      offerExpiresAt: null,
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    };
    this.waitlists.set(rec.id, rec);
    this.recordAudit(
      actor,
      'waitlist.join',
      'waitlists',
      rec.id,
      `Joined waitlist for ${rec.targetDateIst} (#${rec.position})`,
    );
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
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'You can only leave your own waitlist entry.' },
      };
    }
    if (!this.isWaitlistActive(rec)) {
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
    this.expireLapsedSwaps();
    const mine = Array.from(this.switchRequests.values())
      .filter((r) => r.requesterId === actor.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => this.toSwitchRequestDTO(r, actor));
    return { ok: true, requestId, data: mine };
  }

  /** Swaps other candidates have asked of the actor's bookings that can still be answered. */
  async listIncomingSwapRequests(token: string): Promise<ApiResult<SlotSwitchRequestDTO[]>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    this.expireLapsedSwaps();
    const incoming = Array.from(this.switchRequests.values())
      .filter((r) => {
        const asked = r.counterpartyBookingId ? this.bookings.get(r.counterpartyBookingId) : undefined;
        return r.status === 'PENDING' && asked?.candidateId === actor.id && asked.status === 'CONFIRMED';
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => this.toSwitchRequestDTO(r, actor));
    return { ok: true, requestId, data: incoming };
  }

  /** The counterparty accepts (the two bookings trade slots) or declines a swap. No admin step. */
  async respondToSwapRequest(token: string, payload: RespondSwapPayload): Promise<ApiResult<SlotSwitchRequestDTO>> {
    const requestId = createRequestId();
    const refuse = (code: ApiErrorCode, message: string) => ({
      ok: false as const,
      requestId,
      error: { code, message },
    });
    const actor = this.resolveActor(token);
    if (!actor) return refuse('UNAUTHORIZED', 'Authentication required.');
    if (!hasPermission(actor.role, 'switch_requests.respond')) {
      return refuse('FORBIDDEN', 'You do not have permission for this action.');
    }
    const accept = payload.decision === 'ACCEPT';
    if (!accept && payload.decision !== 'DECLINE') return refuse('VALIDATION_ERROR', 'Choose accept or decline.');

    this.expireLapsedSwaps();
    const rec = this.switchRequests.get(payload.switchRequestId);
    if (!rec?.counterpartyBookingId) return refuse('NOT_FOUND', 'Swap request not found.');
    const mine = this.bookings.get(rec.counterpartyBookingId);
    const theirs = this.bookings.get(rec.requesterBookingId);
    if (!mine || mine.candidateId !== actor.id) {
      return refuse('FORBIDDEN', 'Only the candidate this swap was asked of can answer it.');
    }
    // EXPIRED is recorded with why: the cut-off passed (CUTOFF_PASSED) or a booking moved (CONFLICT).
    if (rec.status === 'EXPIRED') {
      return rec.reviewNote === SWAP_WINDOW_CLOSED_NOTE
        ? refuse('CUTOFF_PASSED', 'The swap window has closed.')
        : refuse('CONFLICT', SWAP_CHANGED_MESSAGE);
    }
    if (rec.status !== 'PENDING') return refuse('CONFLICT', ALREADY_ANSWERED_MESSAGE);

    if (!accept) {
      const declined = this.setSwitchStatus(rec, { status: 'REJECTED', reviewedBy: actor.id });
      const requester = this.users.get(rec.requesterId);
      if (requester) this.enqueue('EMAIL', 'swap.declined', rec.id, requester.email);
      this.recordAudit(actor, 'switchRequests.decline', 'slot_switch_requests', rec.id, 'Declined swap');
      return { ok: true, requestId, data: this.toSwitchRequestDTO(declined, actor) };
    }

    const theirSlot = theirs && this.slots.get(theirs.slotId);
    const mySlot = this.slots.get(mine.slotId);
    if (!theirs || theirs.status !== 'CONFIRMED' || mine.status !== 'CONFIRMED' || !theirSlot || !mySlot) {
      return refuse('CONFLICT', SWAP_CHANGED_MESSAGE);
    }
    const refusal = swapSlotRefusal(theirSlot, mySlot);
    if (refusal) return refuse('VALIDATION_ERROR', refusal);

    // Resolve the request first so closing the bookings does not close it too; then close both
    // (freeing both seats) before confirming the exchanged bookings.
    const approved = this.setSwitchStatus(rec, { status: 'APPROVED', reviewedBy: actor.id });
    this.closeBooking(theirs, 'RESCHEDULED', 'Slot swap');
    this.closeBooking(mine, 'RESCHEDULED', 'Slot swap');
    const exchange = (old: LocalBookingRecord, slotId: string, suffix: 'a' | 'b') =>
      this.insertConfirmedBooking(old.candidateId, this.slots.get(slotId)!, {
        topicNote: old.topicNote,
        idempotencyKey: `swap_${rec.id}_${suffix}`,
        rescheduledFromId: old.id,
      });
    const theirNew = exchange(theirs, mySlot.id, 'a');
    const myNew = exchange(mine, theirSlot.id, 'b');
    this.notifyBooking(theirNew, 'booking.rescheduled');
    this.notifyBooking(myNew, 'booking.rescheduled');
    // The new bookings were assigned afresh, so both old interviewers are told their slot was released.
    for (const old of [theirs, mine]) {
      const email = old.interviewerId ? this.users.get(old.interviewerId)?.email : undefined;
      if (email) this.enqueue('EMAIL', 'booking.cancelled', old.id, email);
    }
    this.recordAudit(actor, 'switchRequests.swap', 'slot_switch_requests', rec.id, 'Accepted swap', {
      requesterBookingId: theirs.id,
      counterpartyBookingId: mine.id,
      newRequesterBookingId: theirNew.id,
      newCounterpartyBookingId: myNew.id,
    });
    return { ok: true, requestId, data: this.toSwitchRequestDTO(approved, actor) };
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
    const noUsername = this.usernameRefusal(actor, requestId);
    if (noUsername) return noUsername;

    const kind = payload.kind ?? 'ADMIN';
    if (kind !== 'SWAP' && kind !== 'ADMIN') {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Choose a swap or an admin request.' },
      };
    }
    const reason = sanitizeNote(payload.reason);
    if (reason.length < 3) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Provide a brief reason for the switch request.' },
      };
    }

    const booking = this.bookings.get(payload.requesterBookingId);
    if (!booking || booking.candidateId !== actor.id) {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'You can only request a switch for your own confirmed booking.' },
      };
    }
    if (booking.status !== 'CONFIRMED') {
      return {
        ok: false,
        requestId,
        error: { code: 'CONFLICT', message: 'Only confirmed bookings are eligible for slot switching.' },
      };
    }

    const targetSlot = this.slots.get(payload.targetSlotId);
    if (!targetSlot || targetSlot.slotType === 'BREAK' || targetSlot.id === booking.slotId) {
      return {
        ok: false,
        requestId,
        error: { code: 'VALIDATION_ERROR', message: 'Select a valid different interview slot.' },
      };
    }

    // A swap needs another candidate's confirmed booking in the target slot, and both slots must
    // still be before their booking cut-off.
    let holder: LocalBookingRecord | undefined;
    if (kind === 'SWAP') {
      holder = Array.from(this.bookings.values()).find((b) => b.slotId === targetSlot.id && b.status === 'CONFIRMED');
      if (!holder || holder.candidateId === actor.id) {
        return {
          ok: false,
          requestId,
          error: { code: 'VALIDATION_ERROR', message: 'That slot has no one to swap with.' },
        };
      }
      const own = this.slots.get(booking.slotId);
      const lapsed = (deadline?: string) => !!deadline && Date.now() > Date.parse(deadline);
      if (lapsed(own?.bookingDeadlineUtc) || lapsed(targetSlot.bookingDeadlineUtc)) {
        return { ok: false, requestId, error: { code: 'CUTOFF_PASSED', message: 'The swap window has closed.' } };
      }
      const refusal = swapSlotRefusal(own, targetSlot);
      if (refusal) return { ok: false, requestId, error: { code: 'VALIDATION_ERROR', message: refusal } };
    }

    // One open request (swap or admin) per booking. Lapsed swaps no longer count.
    this.expireLapsedSwaps();
    const hasOpen = Array.from(this.switchRequests.values()).some(
      (r) => r.requesterBookingId === booking.id && isOpenSwitch(r),
    );
    if (hasOpen) {
      return {
        ok: false,
        requestId,
        error: { code: 'CONFLICT', message: 'You already have a pending switch request for this booking.' },
      };
    }

    const ts = new Date().toISOString();
    const rec: SlotSwitchRequestRecord = {
      id: `swr_${createRequestId().slice(0, 8)}`,
      requesterBookingId: booking.id,
      requesterId: actor.id,
      targetSlotId: targetSlot.id,
      counterpartyBookingId: holder?.id ?? null,
      reason,
      status: 'PENDING',
      reviewedBy: null,
      reviewNote: '',
      createdAt: ts,
      updatedAt: ts,
      version: 1,
    };
    this.switchRequests.set(rec.id, rec);
    const holderEmail = holder && this.users.get(holder.candidateId)?.email;
    if (holderEmail) this.enqueue('EMAIL', 'swap.requested', rec.id, holderEmail);
    this.recordAudit(
      actor,
      'switchRequests.create',
      'slot_switch_requests',
      rec.id,
      holder ? `Requested swap into ${targetSlot.label}` : `Requested switch to ${targetSlot.label}`,
      { kind, counterpartyBookingId: holder?.id ?? null },
    );
    return { ok: true, requestId, data: this.toSwitchRequestDTO(rec, actor) };
  }

  async cancelSwitchRequest(token: string, switchRequestId: string): Promise<ApiResult<SlotSwitchRequestDTO>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) {
      return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    }
    this.expireLapsedSwaps();
    const rec = this.switchRequests.get(switchRequestId);
    if (!rec) {
      return { ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Switch request not found.' } };
    }
    if (!isAdminRole(actor.role) && rec.requesterId !== actor.id) {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'You can only cancel your own switch request.' },
      };
    }
    if (!isOpenSwitch(rec)) {
      return { ok: false, requestId, error: { code: 'CONFLICT', message: 'This switch request is already resolved.' } };
    }

    const updated = this.setSwitchStatus(rec, { status: 'CANCELLED' });
    this.recordAudit(actor, 'switchRequests.cancel', 'slot_switch_requests', rec.id, 'Cancelled switch request');
    return { ok: true, requestId, data: this.toSwitchRequestDTO(updated, actor) };
  }
}

export const DEMO_ACCOUNTS = SEED_USERS.filter((u) => u.status === 'ACTIVE').map((u) => ({
  email: u.email,
  role: u.role,
  name: u.fullName,
}));
