import { hasPermission, isAdminRole } from '@/lib/rbac';
import { plural } from '@/lib/plural';
import { isValidDateIst } from '@/lib/scheduling';
import { createRequestId, isSafeHttpUrl } from '@/lib/validators';
import { CHANGE_REQUEST_TRANSITIONS, OUTCOME_LABELS, overallScore } from '@/lib/evaluations';
import { validateMyProfile } from '../../../shared/profile';
import { BULK_INVITE_MAX, validateEmailAddress, validatePersonName } from '../../../shared/identity';
import {
  canInterview,
  interviewerBusyMessage,
  notAnInterviewerMessage,
  rangesOverlap,
} from '../../../shared/interviewers';
import { IST_ZONE, isSameTimeZone } from '@/lib/datetime';
import {
  LocalCoreAdapter,
  isOpenSwitch,
  sanitizeName,
  sanitizeNote,
  type LocalBookingRecord,
} from './localCoreAdapter';
import {
  aliasKey,
  applyLocalMerge,
  LocalMergeError,
  planLocalMerge,
  type LocalMergeStore,
  type LocalProfile,
} from './localMerge';
import type { MergeAccountsPayload, MergePreviewDTO, MergeResultDTO } from '../../../shared/merge';
import {
  BACKUP_RETENTION_COUNT,
  BACKUP_SCHEDULE_TEXT,
  type BackupListDTO,
  type BackupStartDTO,
} from '../../../shared/backups';
import {
  ACCESS_MESSAGE_MAX,
  ACCESS_REQUEST_STATUSES,
  BULK_DECIDE_MAX,
  DECISION_NOTE_MAX,
  DENIAL_COOLDOWN_DAYS,
  MAX_PENDING_REQUESTS,
  charCount,
  sanitizePlainText,
} from '../../../shared/access-requests';
import type {
  ApiAdapter,
  ApiErrorCode,
  ApiResult,
  AssignInterviewerPayload,
  CreateChangeRequestPayload,
  CreateDemoPayload,
  ExportReportPayload,
  ManualBookingPayload,
  MarkAttendancePayload,
  PublishEvaluationPayload,
  ReportRangePayload,
  ReviewSwitchRequestPayload,
  SaveEvaluationPayload,
  UpdateChangeRequestPayload,
  UpdateDemoPayload,
  UpdateWaitlistStatusPayload,
  UpdateMyProfilePayload,
  UserProfileDTO,
  BulkInvitePayload,
  BulkInviteResultDTO,
  InviteUserResultDTO,
  SearchUsersQuery,
  UpdateUserDetailsPayload,
  UserCountsDTO,
  UserDetailDTO,
  UserPageDTO,
  AccessRequestDTO,
  AccessRequestPageDTO,
  AccessRequestQuery,
  AccessRequestStatus,
  AccessRequestStatusDTO,
  ApproveAccessRequestPayload,
  BulkDecideAccessRequestsPayload,
  BulkDecisionOutcome,
  BulkDecisionResultDTO,
  DenyAccessRequestPayload,
  RequestOtpPayload,
  RequestOtpResponse,
  SubmitAccessRequestPayload,
  VerifyAccessCodePayload,
} from '@/services/contract';
import type {
  BookingDTO,
  ChangeRequestDTO,
  ChangeRequestRecord,
  CriterionScore,
  EvaluationDTO,
  EvaluationRecord,
  ExportDTO,
  InterviewSlotRecord,
  NotificationDTO,
  NotificationRecord,
  Permission,
  ReportDTO,
  SlotSwitchRequestDTO,
  SlotSwitchRequestRecord,
  TechnicalDemoDTO,
  TechnicalDemoRecord,
  UserDTO,
  WaitlistDTO,
} from '@/types/domain';

export { DEMO_ACCOUNTS } from './localCoreAdapter';

const OFFER_TTL_MS = 24 * 3600 * 1000;
const EARLY_START_MS = 15 * 60 * 1000;
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const ATTENDANCE = ['PRESENT', 'LATE', 'NO_SHOW', 'EXCUSED'];

class ApiFailure extends Error {
  readonly code: ApiErrorCode;

  constructor(code: ApiErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function fail(code: ApiErrorCode, message: string): never {
  throw new ApiFailure(code, message);
}

/** Multi-line text: trimmed and capped, line breaks kept. */
const longText = (raw: unknown, max = 4000) =>
  String(raw ?? '')
    .trim()
    .slice(0, max);
const newId = (prefix: string) => `${prefix}_${createRequestId().slice(0, 8)}`;
const newest = <T extends { createdAt: string }>(a: T, b: T) => b.createdAt.localeCompare(a.createdAt);
const average = (values: number[]) =>
  values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null;

/**
 * Phases 6â€“10 on top of the Phase 1â€“5 core: admin controls, evaluations,
 * technical operations, the notification queue and reports.
 * Rules mirror the Worker's admin, evaluation, ops and report routes in api/src/routes.
 */
export class LocalDevAdapter extends LocalCoreAdapter implements ApiAdapter {
  private changeRequests = new Map<string, ChangeRequestRecord>();
  private demos = new Map<string, TechnicalDemoRecord>();
  /** Access requests (docs/ACCESS_REQUESTS.md); two pending ones are seeded for the demo. */
  private accessRequests = new Map<string, AccessRequestDTO>(SEED_ACCESS_REQUESTS.map((r) => [r.id, { ...r }]));
  /** The demo's stand-in for the Worker's HttpOnly proof cookie: the email this browser verified. */
  private accessProof: { email: string; source: 'GOOGLE' | 'EMAIL_CODE' } | null = null;
  private accessCodes = new Map<string, { code: string; expiresAt: number; attempts: number }>();

  private async guarded<T>(token: string, permission: Permission, fn: (actor: UserDTO) => T): Promise<ApiResult<T>> {
    const requestId = createRequestId();
    try {
      const actor = this.resolveActor(token);
      if (!actor) return fail('UNAUTHORIZED', 'Authentication required.');
      if (!hasPermission(actor.role, permission)) {
        fail('FORBIDDEN', 'You do not have permission for this action.');
      }
      return { ok: true, requestId, data: fn(actor) };
    } catch (err) {
      if (err instanceof ApiFailure) {
        return { ok: false, requestId, error: { code: err.code, message: err.message } };
      }
      throw err;
    }
  }

  private nameOf(userId: string | null): string {
    return (userId && this.users.get(userId)?.fullName) || 'Unknown user';
  }

  private bookingWithSlot(bookingId: string): { booking: LocalBookingRecord; slot: InterviewSlotRecord } {
    const booking = this.bookings.get(bookingId);
    const slot = booking && this.slots.get(booking.slotId);
    if (!booking || !slot) return fail('NOT_FOUND', 'Booking not found.');
    return { booking, slot };
  }

  private bookableSlot(slotId: string): InterviewSlotRecord {
    const slot = this.slots.get(slotId);
    if (!slot) return fail('NOT_FOUND', 'Slot not found.');
    if (slot.slotType === 'BREAK' || slot.status !== 'OPEN' || slot.bookedCount >= slot.capacity) {
      fail('SLOT_FULL', 'This slot is unavailable for booking.');
    }
    if (Date.parse(slot.startUtc) <= Date.now()) fail('CUTOFF_PASSED', 'This slot has already started.');
    return slot;
  }

  private activeStaff(userId: string, message: string): UserDTO {
    const user = this.users.get(userId);
    if (!user || user.status !== 'ACTIVE' || user.role === 'CANDIDATE') {
      return fail('VALIDATION_ERROR', message);
    }
    return user;
  }

  // --- Phase 6: Admin controls ---
  createManualBooking(token: string, payload: ManualBookingPayload): Promise<ApiResult<BookingDTO>> {
    return this.guarded(token, 'bookings.manage_all', (actor) => {
      const candidate = this.users.get(payload.candidateId);
      if (!candidate || candidate.role !== 'CANDIDATE' || candidate.status === 'SUSPENDED') {
        return fail('VALIDATION_ERROR', 'Choose a candidate account that is not suspended.');
      }
      const slot = this.bookableSlot(payload.slotId);
      if (this.activeBookingCount(candidate.id) >= this.settings.maxActiveBookingsPerCandidate) {
        fail('DUPLICATE_BOOKING', 'This candidate already has an active booking.');
      }
      const booking = this.insertConfirmedBooking(candidate.id, slot, {
        topicNote: sanitizeName(payload.topicNote ?? ''),
        idempotencyKey: `manual_${createRequestId()}`,
      });
      this.notifyBooking(booking, 'booking.confirmed');
      this.recordAudit(
        actor,
        'bookings.manualCreate',
        'bookings',
        booking.id,
        `Booked ${candidate.email} into ${slot.dateIst} ${slot.label}`,
      );
      return this.toBookingDTO(booking, true);
    });
  }

  assignInterviewer(token: string, payload: AssignInterviewerPayload): Promise<ApiResult<BookingDTO>> {
    return this.guarded(token, 'bookings.manage_all', (actor) => {
      const { booking, slot } = this.bookingWithSlot(payload.bookingId);
      if (booking.status !== 'CONFIRMED') fail('CONFLICT', 'Only confirmed bookings can be assigned.');
      const interviewerId = payload.interviewerId || null;
      if (interviewerId === booking.interviewerId) return this.toBookingDTO(booking, true);
      // Only INTERVIEWER accounts, plus founders when foundersCanInterview is on
      // (shared/interviewers.ts; docs/INTERVIEWER_ASSIGNMENT.md).
      const founders = this.settings.foundersCanInterview;
      const interviewer = interviewerId ? this.users.get(interviewerId) : null;
      if (
        interviewerId &&
        (!interviewer || interviewer.status !== 'ACTIVE' || !canInterview(interviewer.role, founders))
      ) {
        fail('VALIDATION_ERROR', notAnInterviewerMessage(founders));
      }
      if (interviewer) {
        // One interview at a time: any other CONFIRMED booking of theirs that overlaps, including
        // another seat of the same slot.
        for (const other of this.bookings.values()) {
          if (other.id === booking.id || other.interviewerId !== interviewer.id) continue;
          if (other.status !== 'CONFIRMED') continue;
          const s = this.slots.get(other.slotId);
          if (s && rangesOverlap(s.startUtc, s.endUtc, slot.startUtc, slot.endUtc)) {
            fail(
              'CONFLICT',
              interviewerBusyMessage(interviewer.fullName, {
                startUtc: s.startUtc,
                endUtc: s.endUtc,
                candidateName: this.users.get(other.candidateId)?.fullName,
              }),
            );
          }
        }
      }
      const updated: LocalBookingRecord = {
        ...booking,
        interviewerId,
        updatedAt: new Date().toISOString(),
        version: booking.version + 1,
      };
      this.bookings.set(updated.id, updated);
      const key = `${updated.id}|v${updated.version}`;
      if (interviewer) this.enqueue('EMAIL', 'interviewer.assigned', key, interviewer.email);
      const candidate = this.users.get(updated.candidateId);
      if (candidate) this.enqueue('CALENDAR', 'calendar.upsert', key, candidate.email);
      this.recordAudit(
        actor,
        'bookings.assignInterviewer',
        'bookings',
        updated.id,
        interviewer ? `Assigned ${interviewer.fullName}` : 'Removed the interviewer',
      );
      return this.toBookingDTO(updated, true);
    });
  }

  listAllWaitlists(token: string): Promise<ApiResult<WaitlistDTO[]>> {
    return this.guarded(token, 'waitlist.manage_all', () =>
      Array.from(this.waitlists.values())
        .sort((a, b) => b.targetDateIst.localeCompare(a.targetDateIst) || a.position - b.position)
        .map((w) => this.toWaitlistDTO(w, true)),
    );
  }

  updateWaitlistStatus(token: string, payload: UpdateWaitlistStatusPayload): Promise<ApiResult<WaitlistDTO>> {
    return this.guarded(token, 'waitlist.manage_all', (actor) => {
      const rec = this.waitlists.get(payload.waitlistId);
      if (!rec) return fail('NOT_FOUND', 'Waitlist entry not found.');
      const current = this.waitlistStatus(rec);
      const allowed: Record<string, string[]> = {
        WAITING: ['OFFERED', 'EXPIRED', 'CANCELLED'],
        OFFERED: ['CONVERTED', 'EXPIRED', 'CANCELLED'],
      };
      if (!(allowed[current] ?? []).includes(payload.status)) {
        fail('CONFLICT', `This waitlist entry cannot go from ${current} to ${payload.status}.`);
      }
      if (payload.status === 'CONVERTED') {
        const booked = Array.from(this.bookings.values()).some(
          (b) =>
            b.candidateId === rec.candidateId &&
            b.status === 'CONFIRMED' &&
            this.slots.get(b.slotId)?.dateIst === rec.targetDateIst,
        );
        if (!booked) {
          fail('CONFLICT', 'Book the candidate on this date before marking the entry converted.');
        }
      }
      const now = Date.now();
      const updated = {
        ...rec,
        status: payload.status,
        offerExpiresAt: payload.status === 'OFFERED' ? new Date(now + OFFER_TTL_MS).toISOString() : rec.offerExpiresAt,
        updatedAt: new Date(now).toISOString(),
        version: rec.version + 1,
      };
      this.waitlists.set(updated.id, updated);
      const candidate = this.users.get(rec.candidateId);
      if (payload.status === 'OFFERED' && candidate) {
        this.enqueue('EMAIL', 'waitlist.offered', rec.id, candidate.email);
      }
      this.recordAudit(actor, 'waitlist.updateStatus', 'waitlists', rec.id, `${current} â†’ ${payload.status}`);
      return this.toWaitlistDTO(updated, true);
    });
  }

  listAllSwitchRequests(token: string): Promise<ApiResult<SlotSwitchRequestDTO[]>> {
    return this.guarded(token, 'switch_requests.approve', (actor) => {
      this.expireLapsedSwaps();
      return Array.from(this.switchRequests.values())
        .sort(newest)
        .map((r) => this.toSwitchRequestDTO(r, actor, true));
    });
  }

  reviewSwitchRequest(token: string, payload: ReviewSwitchRequestPayload): Promise<ApiResult<SlotSwitchRequestDTO>> {
    return this.guarded(token, 'switch_requests.approve', (actor) => {
      if (payload.decision !== 'APPROVE' && payload.decision !== 'REJECT') {
        fail('VALIDATION_ERROR', 'Choose approve or reject.');
      }
      const reviewNote = sanitizeNote(payload.reviewNote ?? '');
      const approved = payload.decision === 'APPROVE';
      if (!approved && reviewNote.length < 3) {
        fail('VALIDATION_ERROR', 'Add a short note explaining the rejection.');
      }
      this.expireLapsedSwaps();
      const rec = this.switchRequests.get(payload.switchRequestId);
      if (!rec) return fail('NOT_FOUND', 'Switch request not found.');
      // Swaps are settled between the two candidates; admins only see them (docs/SLOT_SWAPS.md).
      if (rec.counterpartyBookingId) fail('CONFLICT', 'Candidates settle swaps themselves.');
      if (!isOpenSwitch(rec)) fail('CONFLICT', 'This switch request is already resolved.');
      const booking = this.bookings.get(rec.requesterBookingId);
      if (!booking) return fail('NOT_FOUND', 'Booking not found.');

      // The admin may move the candidate into any free slot, not only the one they asked for.
      let target: InterviewSlotRecord | null = null;
      if (approved) {
        if (booking.status !== 'CONFIRMED') fail('CONFLICT', 'The original booking is no longer confirmed.');
        const newSlotId = payload.targetSlotId?.trim() || rec.targetSlotId;
        if (!newSlotId) fail('VALIDATION_ERROR', 'Choose a slot to move the candidate to.');
        if (newSlotId === booking.slotId) {
          fail('VALIDATION_ERROR', 'Choose a slot other than the candidate’s current one.');
        }
        const slot = this.slots.get(newSlotId ?? '');
        if (!slot) return fail('NOT_FOUND', 'Slot not found.');
        if (slot.slotType !== 'INTERVIEW' || slot.status !== 'OPEN' || slot.bookedCount >= slot.capacity) {
          fail('SLOT_FULL', 'Target slot is unavailable.');
        }
        if (Date.parse(slot.startUtc) <= Date.now()) fail('CUTOFF_PASSED', 'The requested slot has already started.');
        target = slot;
      }
      // Resolve the request first so moving the booking does not auto-cancel it.
      const updated: SlotSwitchRequestRecord = {
        ...rec,
        status: approved ? 'APPROVED' : 'REJECTED',
        targetSlotId: target ? target.id : rec.targetSlotId,
        reviewedBy: actor.id,
        reviewNote,
        updatedAt: new Date().toISOString(),
        version: rec.version + 1,
      };
      this.switchRequests.set(updated.id, updated);
      if (target) {
        this.moveBooking(booking, target, 'Slot switch approved', `switch_${rec.id}`);
      } else {
        const requester = this.users.get(rec.requesterId);
        if (requester) this.enqueue('EMAIL', 'switch.rejected', rec.id, requester.email);
      }
      this.recordAudit(
        actor,
        'switchRequests.review',
        'slot_switch_requests',
        rec.id,
        `${updated.status}${reviewNote ? `: ${reviewNote}` : ''}`,
        target
          ? { requestedSlotId: rec.targetSlotId, targetSlotId: target.id, overridden: target.id !== rec.targetSlotId }
          : {},
      );
      return this.toSwitchRequestDTO(updated, actor, true);
    });
  }

  // --- Phase 7: Interviewer portal ---
  listAssignedBookings(token: string): Promise<ApiResult<BookingDTO[]>> {
    return this.guarded(token, 'bookings.view_assigned', (actor) =>
      Array.from(this.bookings.values())
        .filter(
          (b) =>
            b.status !== 'CANCELLED' &&
            b.status !== 'RESCHEDULED' &&
            (isAdminRole(actor.role) || b.interviewerId === actor.id),
        )
        .map((b) => this.toBookingDTO(b, true))
        .sort((a, b) => a.slotStartUtc.localeCompare(b.slotStartUtc)),
    );
  }

  /** The booking, if this person may run it and it has started. */
  private conductableBooking(actor: UserDTO, bookingId: string): LocalBookingRecord {
    const { booking, slot } = this.bookingWithSlot(bookingId);
    if (!isAdminRole(actor.role) && booking.interviewerId !== actor.id) {
      fail('FORBIDDEN', 'This interview is not assigned to you.');
    }
    if (booking.status === 'CANCELLED' || booking.status === 'RESCHEDULED') {
      fail('CONFLICT', 'This booking is no longer active.');
    }
    if (Date.parse(slot.startUtc) - EARLY_START_MS > Date.now()) {
      fail('CONFLICT', 'This interview has not started yet.');
    }
    return booking;
  }

  markAttendance(token: string, payload: MarkAttendancePayload): Promise<ApiResult<BookingDTO>> {
    return this.guarded(token, 'evaluations.submit', (actor) => {
      if (!ATTENDANCE.includes(payload.attendance)) fail('VALIDATION_ERROR', 'Choose an attendance value.');
      const booking = this.conductableBooking(actor, payload.bookingId);
      const attended = payload.attendance === 'PRESENT' || payload.attendance === 'LATE';
      if (!attended && Array.from(this.evaluations.values()).some((e) => e.bookingId === booking.id)) {
        fail('CONFLICT', 'This interview already has a scorecard, so it cannot be marked as missed.');
      }
      const updated: LocalBookingRecord = {
        ...booking,
        attendance: payload.attendance,
        status: attended ? 'COMPLETED' : 'NO_SHOW',
        updatedAt: new Date().toISOString(),
        version: booking.version + 1,
      };
      this.bookings.set(updated.id, updated);
      // The interview happened (or was missed): any request still open on this booking closes with it.
      this.closeOpenRequests(updated.id);
      this.recordAudit(actor, 'bookings.markAttendance', 'bookings', updated.id, `Marked ${payload.attendance}`);
      return this.toBookingDTO(updated, true);
    });
  }

  private toEvaluationDTO(e: EvaluationRecord): EvaluationDTO {
    const { booking, slot } = this.bookingWithSlot(e.bookingId);
    return {
      id: e.id,
      bookingId: e.bookingId,
      candidateName: this.nameOf(booking.candidateId),
      slotDateIst: slot.dateIst,
      slotLabel: slot.label,
      interviewerId: e.interviewerId,
      interviewerName: this.nameOf(e.interviewerId),
      criteriaScores: e.criteriaScores.map((c) => ({ ...c })),
      overallScore: e.overallScore,
      outcome: e.outcome,
      privateNotes: e.privateNotes,
      candidateFeedback: e.candidateFeedback,
      isPublished: e.isPublished,
      publishedAt: e.publishedAt,
      updatedAt: e.updatedAt,
    };
  }

  listEvaluations(token: string): Promise<ApiResult<EvaluationDTO[]>> {
    return this.guarded(token, 'evaluations.view_private', (actor) =>
      Array.from(this.evaluations.values())
        .filter((e) => isAdminRole(actor.role) || e.interviewerId === actor.id)
        .sort(newest)
        .map((e) => this.toEvaluationDTO(e)),
    );
  }

  saveEvaluation(token: string, payload: SaveEvaluationPayload): Promise<ApiResult<EvaluationDTO>> {
    return this.guarded(token, 'evaluations.submit', (actor) => {
      const booking = this.conductableBooking(actor, payload.bookingId);
      if (booking.status === 'NO_SHOW') {
        fail('CONFLICT', 'The candidate did not attend, so there is nothing to score.');
      }
      if (!Object.keys(OUTCOME_LABELS).includes(payload.outcome)) fail('VALIDATION_ERROR', 'Choose an outcome.');
      const scores: CriterionScore[] = this.settings.defaultRubric.map((c) => {
        const score = payload.scores.find((s) => s.criterionId === c.id)?.score;
        if (score === undefined || !Number.isInteger(score) || score < 1 || score > c.maxScore) {
          return fail('VALIDATION_ERROR', `Score "${c.label}" from 1 to ${c.maxScore}.`);
        }
        return { criterionId: c.id, label: c.label, score, maxScore: c.maxScore };
      });
      const existing = Array.from(this.evaluations.values()).find(
        (e) => e.bookingId === booking.id && e.interviewerId === actor.id,
      );
      if (existing?.isPublished) {
        fail('CONFLICT', 'This scorecard is published. Unpublish it before editing.');
      }

      const ts = new Date().toISOString();
      const record: EvaluationRecord = {
        id: existing?.id ?? newId('evl'),
        bookingId: booking.id,
        interviewerId: actor.id,
        criteriaScores: scores,
        overallScore: overallScore(scores),
        outcome: payload.outcome,
        privateNotes: longText(payload.privateNotes),
        candidateFeedback: longText(payload.candidateFeedback),
        isPublished: false,
        publishedAt: null,
        publishedBy: null,
        createdAt: existing?.createdAt ?? ts,
        updatedAt: ts,
        version: (existing?.version ?? 0) + 1,
      };
      this.evaluations.set(record.id, record);
      if (booking.status !== 'COMPLETED') {
        this.bookings.set(booking.id, {
          ...booking,
          status: 'COMPLETED',
          attendance: booking.attendance === 'PENDING' ? 'PRESENT' : booking.attendance,
          updatedAt: ts,
          version: booking.version + 1,
        });
        this.closeOpenRequests(booking.id);
      }
      this.recordAudit(actor, 'evaluations.save', 'evaluations', record.id, `Saved scorecard for ${booking.id}`);
      return this.toEvaluationDTO(record);
    });
  }

  publishEvaluation(token: string, payload: PublishEvaluationPayload): Promise<ApiResult<EvaluationDTO>> {
    return this.guarded(token, 'evaluations.publish', (actor) => {
      const rec = this.evaluations.get(payload.evaluationId);
      if (!rec) return fail('NOT_FOUND', 'Scorecard not found.');
      const publish = payload.publish === true;
      if (publish === rec.isPublished) return this.toEvaluationDTO(rec);
      if (publish && rec.candidateFeedback.length < 10) {
        fail('VALIDATION_ERROR', 'Add candidate feedback (at least 10 characters) before publishing.');
      }
      const ts = new Date().toISOString();
      const updated: EvaluationRecord = {
        ...rec,
        isPublished: publish,
        publishedAt: publish ? ts : null,
        publishedBy: publish ? actor.id : null,
        updatedAt: ts,
        version: rec.version + 1,
      };
      this.evaluations.set(updated.id, updated);
      const candidate = this.users.get(this.bookings.get(rec.bookingId)?.candidateId ?? '');
      if (publish && candidate) this.enqueue('EMAIL', 'evaluation.published', rec.id, candidate.email);
      this.recordAudit(
        actor,
        publish ? 'evaluations.publish' : 'evaluations.unpublish',
        'evaluations',
        rec.id,
        publish ? 'Published results to the candidate' : 'Withdrew published results',
      );
      return this.toEvaluationDTO(updated);
    });
  }

  // --- Phase 8: Technical operations ---
  private toChangeRequestDTO(r: ChangeRequestRecord): ChangeRequestDTO {
    return {
      id: r.id,
      title: r.title,
      description: r.description,
      category: r.category,
      priority: r.priority,
      status: r.status,
      requestedByName: this.nameOf(r.requestedBy),
      assignedTo: r.assignedTo,
      assignedToName: r.assignedTo ? this.nameOf(r.assignedTo) : null,
      devNotes: r.devNotes,
      qaNotes: r.qaNotes,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  listChangeRequests(token: string): Promise<ApiResult<ChangeRequestDTO[]>> {
    return this.guarded(token, 'ops.cr_manage', () =>
      Array.from(this.changeRequests.values())
        .sort(newest)
        .map((r) => this.toChangeRequestDTO(r)),
    );
  }

  createChangeRequest(token: string, payload: CreateChangeRequestPayload): Promise<ApiResult<ChangeRequestDTO>> {
    return this.guarded(token, 'ops.cr_manage', (actor) => {
      const title = sanitizeName(payload.title);
      const description = longText(payload.description);
      if (title.length < 3 || description.length < 5) {
        fail('VALIDATION_ERROR', 'Add a title and a short description.');
      }
      if (!PRIORITIES.includes(payload.priority)) fail('VALIDATION_ERROR', 'Choose a priority from P0 to P3.');
      const ts = new Date().toISOString();
      const rec: ChangeRequestRecord = {
        id: newId('crq'),
        title,
        description,
        category: sanitizeName(payload.category) || 'General',
        priority: payload.priority,
        status: 'PROPOSED',
        requestedBy: actor.id,
        assignedTo: null,
        devNotes: '',
        qaNotes: '',
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      };
      this.changeRequests.set(rec.id, rec);
      this.recordAudit(actor, 'changeRequests.create', 'change_requests', rec.id, `${rec.priority} ${title}`);
      return this.toChangeRequestDTO(rec);
    });
  }

  updateChangeRequest(token: string, payload: UpdateChangeRequestPayload): Promise<ApiResult<ChangeRequestDTO>> {
    return this.guarded(token, 'ops.cr_manage', (actor) => {
      const rec = this.changeRequests.get(payload.changeRequestId);
      if (!rec) return fail('NOT_FOUND', 'Change request not found.');
      const status = payload.status ?? rec.status;
      if (status !== rec.status && !CHANGE_REQUEST_TRANSITIONS[rec.status].includes(status)) {
        fail('CONFLICT', `A change request cannot go from ${rec.status} to ${status}.`);
      }
      if (payload.priority !== undefined && !PRIORITIES.includes(payload.priority)) {
        fail('VALIDATION_ERROR', 'Choose a priority from P0 to P3.');
      }
      if (payload.assignedTo) this.activeStaff(payload.assignedTo, 'Assign an active team member.');
      const updated: ChangeRequestRecord = {
        ...rec,
        status,
        priority: payload.priority ?? rec.priority,
        assignedTo: payload.assignedTo === undefined ? rec.assignedTo : payload.assignedTo || null,
        devNotes: payload.devNotes === undefined ? rec.devNotes : longText(payload.devNotes),
        qaNotes: payload.qaNotes === undefined ? rec.qaNotes : longText(payload.qaNotes),
        updatedAt: new Date().toISOString(),
        version: rec.version + 1,
      };
      this.changeRequests.set(updated.id, updated);
      this.recordAudit(
        actor,
        'changeRequests.update',
        'change_requests',
        rec.id,
        status === rec.status ? 'Updated details' : `${rec.status} â†’ ${status}`,
      );
      return this.toChangeRequestDTO(updated);
    });
  }

  private toDemoDTO(d: TechnicalDemoRecord): TechnicalDemoDTO {
    return {
      id: d.id,
      title: d.title,
      presenterId: d.presenterId,
      presenterName: this.nameOf(d.presenterId),
      startUtc: d.startUtc,
      endUtc: d.endUtc,
      meetingLink: d.meetingLink,
      attendeeIds: [...d.attendeeIds],
      attendeeNames: d.attendeeIds.map((id) => this.nameOf(id)),
      status: d.status,
      summaryNotes: d.summaryNotes,
      calendarSyncStatus: d.calendarSyncStatus,
    };
  }

  listDemos(token: string): Promise<ApiResult<TechnicalDemoDTO[]>> {
    return this.guarded(token, 'ops.demos_manage', (actor) =>
      Array.from(this.demos.values())
        .filter((d) => isAdminRole(actor.role) || d.presenterId === actor.id || d.attendeeIds.includes(actor.id))
        .sort((a, b) => b.startUtc.localeCompare(a.startUtc))
        .map((d) => this.toDemoDTO(d)),
    );
  }

  createDemo(token: string, payload: CreateDemoPayload): Promise<ApiResult<TechnicalDemoDTO>> {
    return this.guarded(token, 'ops.cr_manage', (actor) => {
      const title = sanitizeName(payload.title);
      if (title.length < 3) fail('VALIDATION_ERROR', 'Add a title for the demo.');
      const start = Date.parse(payload.startUtc);
      const end = Date.parse(payload.endUtc);
      if (Number.isNaN(start) || Number.isNaN(end) || end <= start) {
        fail('VALIDATION_ERROR', 'The end time must be after the start time.');
      }
      if (start <= Date.now()) fail('VALIDATION_ERROR', 'Schedule the demo in the future.');
      const meetingLink = String(payload.meetingLink ?? '').trim();
      if (meetingLink && !isSafeHttpUrl(meetingLink)) {
        fail('VALIDATION_ERROR', 'The meeting link must start with http:// or https://.');
      }
      const presenter = this.activeStaff(payload.presenterId, 'Choose an active presenter.');
      const attendeeIds = Array.from(new Set(payload.attendeeIds)).filter((id) => id !== presenter.id);
      attendeeIds.forEach((id) => this.activeStaff(id, 'Attendees must be active team members.'));
      const ts = new Date().toISOString();
      const rec: TechnicalDemoRecord = {
        id: newId('dmo'),
        title,
        presenterId: presenter.id,
        startUtc: new Date(start).toISOString(),
        endUtc: new Date(end).toISOString(),
        meetingLink,
        attendeeIds,
        status: 'SCHEDULED',
        summaryNotes: '',
        calendarEventId: null,
        calendarSyncStatus: 'PENDING',
        createdAt: ts,
        updatedAt: ts,
        version: 1,
      };
      this.demos.set(rec.id, rec);
      this.enqueue('CALENDAR', 'demo.upsert', `${rec.id}|v1`, presenter.email);
      this.recordAudit(actor, 'demos.create', 'technical_demos', rec.id, `Scheduled ${title}`);
      return this.toDemoDTO(rec);
    });
  }

  updateDemo(token: string, payload: UpdateDemoPayload): Promise<ApiResult<TechnicalDemoDTO>> {
    return this.guarded(token, 'ops.cr_manage', (actor) => {
      const rec = this.demos.get(payload.demoId);
      if (!rec) return fail('NOT_FOUND', 'Demo not found.');
      if (payload.status !== undefined) {
        if (payload.status !== 'COMPLETED' && payload.status !== 'CANCELLED') {
          fail('VALIDATION_ERROR', 'Demos can be completed or cancelled.');
        }
        if (rec.status !== 'SCHEDULED') fail('CONFLICT', 'This demo is already closed.');
      }
      const updated: TechnicalDemoRecord = {
        ...rec,
        status: payload.status ?? rec.status,
        summaryNotes: payload.summaryNotes === undefined ? rec.summaryNotes : longText(payload.summaryNotes),
        updatedAt: new Date().toISOString(),
        version: rec.version + 1,
      };
      this.demos.set(updated.id, updated);
      const presenter = this.users.get(rec.presenterId);
      if (payload.status === 'CANCELLED' && presenter) {
        this.enqueue('CALENDAR', 'demo.delete', `${rec.id}|v${updated.version}`, presenter.email);
      }
      this.recordAudit(actor, 'demos.update', 'technical_demos', rec.id, `Updated ${rec.title} (${updated.status})`);
      return this.toDemoDTO(updated);
    });
  }

  // --- Phase 9: Notification queue ---
  private toNotificationDTO(n: NotificationRecord): NotificationDTO {
    return {
      id: n.id,
      channel: n.channel,
      recipientEmail: n.recipientEmail,
      template: n.template,
      status: n.status,
      attempts: n.attempts,
      lastError: n.lastError,
      nextRetryAt: n.nextRetryAt,
      sentAt: n.sentAt,
      createdAt: n.createdAt,
    };
  }

  listNotifications(token: string): Promise<ApiResult<NotificationDTO[]>> {
    return this.guarded(token, 'notifications.manage', () =>
      Array.from(this.notifications.values())
        .reverse()
        .slice(0, 200)
        .map((n) => this.toNotificationDTO(n)),
    );
  }

  retryNotification(token: string, notificationId: string): Promise<ApiResult<NotificationDTO>> {
    return this.guarded(token, 'notifications.manage', (actor) => {
      const rec = this.notifications.get(notificationId);
      if (!rec) return fail('NOT_FOUND', 'Notification not found.');
      if (rec.status !== 'FAILED' && rec.status !== 'DEAD_LETTER') {
        fail('CONFLICT', 'Only failed notifications can be retried.');
      }
      const updated: NotificationRecord = {
        ...rec,
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: null,
        updatedAt: new Date().toISOString(),
        version: rec.version + 1,
      };
      this.notifications.set(updated.id, updated);
      this.recordAudit(actor, 'notifications.retry', 'notifications', rec.id, `Requeued ${rec.template}`);
      return this.toNotificationDTO(updated);
    });
  }

  /** Local mode has no Gmail or Calendar, and says so instead of reporting fake deliveries. */
  processNotifications(token: string): Promise<ApiResult<{ sent: number; failed: number }>> {
    return this.guarded(token, 'notifications.manage', () =>
      fail(
        'INTEGRATION_FAILED',
        'Local demo mode never sends email or calendar events. Use the Worker API (VITE_API_MODE=d1) to deliver them.',
      ),
    );
  }

  /** Local demo mode has no database to back up; it says so (the Backups tab shows "not configured"). */
  listBackups(token: string): Promise<ApiResult<BackupListDTO>> {
    return this.guarded(token, 'ops.backups_view', () => ({
      configured: false,
      environment: 'local demo',
      schedule: BACKUP_SCHEDULE_TEXT,
      retentionCount: BACKUP_RETENTION_COUNT,
      encryption: false,
      current: null,
      backups: [],
    }));
  }

  runBackup(token: string): Promise<ApiResult<BackupStartDTO>> {
    return this.guarded(token, 'ops.backups_run', () =>
      fail('CONFLICT', 'Local demo mode has no database to back up. Use the Worker API (VITE_API_MODE=d1).'),
    );
  }

  // --- Phase 10: Reports ---
  private rangeData({ fromDateIst, toDateIst }: ReportRangePayload) {
    if (!isValidDateIst(fromDateIst) || !isValidDateIst(toDateIst) || fromDateIst > toDateIst) {
      fail('VALIDATION_ERROR', 'Choose a valid date range.');
    }
    const inRange = (slotId: string) => {
      const date = this.slots.get(slotId)?.dateIst ?? '';
      return date >= fromDateIst && date <= toDateIst;
    };
    const bookings = Array.from(this.bookings.values()).filter((b) => inRange(b.slotId));
    const ids = new Set(bookings.map((b) => b.id));
    return {
      bookings,
      evaluations: Array.from(this.evaluations.values()).filter((e) => ids.has(e.bookingId)),
      slots: Array.from(this.slots.values()).filter(
        (s) => inRange(s.id) && s.slotType === 'INTERVIEW' && s.status !== 'CANCELLED',
      ),
    };
  }

  private buildReport(range: ReportRangePayload): ReportDTO {
    const { bookings, evaluations, slots } = this.rangeData(range);
    const report: ReportDTO = {
      fromDateIst: range.fromDateIst,
      toDateIst: range.toDateIst,
      totalBookings: bookings.length,
      bookingsByStatus: { CONFIRMED: 0, CANCELLED: 0, RESCHEDULED: 0, COMPLETED: 0, NO_SHOW: 0 },
      attendance: { PENDING: 0, PRESENT: 0, LATE: 0, NO_SHOW: 0, EXCUSED: 0 },
      outcomes: { STRONG_YES: 0, YES: 0, MAYBE: 0, NO: 0, NEEDS_FOLLOWUP: 0 },
      // A blocked slot only ever offered the seats that were taken before it was blocked.
      seatsOffered: slots.reduce((sum, s) => sum + (s.status === 'BLOCKED' ? s.bookedCount : s.capacity), 0),
      seatsBooked: slots.reduce((sum, s) => sum + s.bookedCount, 0),
      averageScore: average(evaluations.map((e) => e.overallScore)),
      interviewers: [],
    };
    const held = bookings.filter((b) => b.status !== 'CANCELLED' && b.status !== 'RESCHEDULED');
    for (const b of bookings) report.bookingsByStatus[b.status] += 1;
    for (const b of held) report.attendance[b.attendance] += 1;
    for (const e of evaluations) report.outcomes[e.outcome] += 1;
    const ids = new Set([
      ...held.flatMap((b) => (b.interviewerId ? [b.interviewerId] : [])),
      ...evaluations.map((e) => e.interviewerId),
    ]);
    report.interviewers = Array.from(ids, (id) => {
      const assigned = held.filter((b) => b.interviewerId === id);
      const scored = evaluations.filter((e) => e.interviewerId === id);
      return {
        interviewerId: id,
        name: this.nameOf(id),
        assigned: assigned.length,
        completed: assigned.filter((b) => b.status === 'COMPLETED').length,
        evaluated: new Set(scored.map((e) => e.bookingId)).size,
        averageScore: average(scored.map((e) => e.overallScore)),
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
    return report;
  }

  getReport(token: string, payload: ReportRangePayload): Promise<ApiResult<ReportDTO>> {
    return this.guarded(token, 'reports.export', () => this.buildReport(payload));
  }

  exportReport(token: string, payload: ExportReportPayload): Promise<ApiResult<ExportDTO>> {
    return this.guarded(token, 'reports.export', (actor) => {
      const { bookings, evaluations } = this.rangeData(payload);
      let headers: string[];
      let rows: Array<Array<string | number>>;
      if (payload.kind === 'bookings') {
        headers = [
          'Booking ID',
          'Date (IST)',
          'Slot',
          'Start (UTC)',
          'Candidate',
          'Candidate email',
          'Interviewer',
          'Status',
          'Attendance',
          'Topic',
          'Cancel reason',
        ];
        rows = bookings.map((b) => {
          const d = this.toBookingDTO(b, true);
          return [
            d.id,
            d.slotDateIst,
            d.slotLabel,
            d.slotStartUtc,
            d.candidateName ?? '',
            d.candidateEmail ?? '',
            d.interviewerName ?? '',
            d.status,
            d.attendance,
            d.topicNote,
            d.cancelReason,
          ];
        });
      } else if (payload.kind === 'evaluations') {
        // Private notes are left out on purpose: exported files travel further than the app does.
        headers = [
          'Evaluation ID',
          'Date (IST)',
          'Candidate',
          'Interviewer',
          'Overall (of 5)',
          'Outcome',
          'Scores',
          'Candidate feedback',
          'Published',
        ];
        rows = evaluations.map((e) => {
          const d = this.toEvaluationDTO(e);
          return [
            d.id,
            d.slotDateIst,
            d.candidateName,
            d.interviewerName,
            d.overallScore,
            d.outcome,
            d.criteriaScores.map((c) => `${c.label}: ${c.score}/${c.maxScore}`).join('; '),
            d.candidateFeedback,
            d.isPublished ? 'Yes' : 'No',
          ];
        });
      } else if (payload.kind === 'interviewers') {
        headers = ['Interviewer', 'Assigned', 'Completed', 'Scorecards', 'Average score (of 5)'];
        rows = this.buildReport(payload).interviewers.map((i) => [
          i.name,
          i.assigned,
          i.completed,
          i.evaluated,
          i.averageScore ?? '',
        ]);
      } else {
        return fail('VALIDATION_ERROR', 'Unknown export type.');
      }
      this.recordAudit(
        actor,
        'reports.export',
        'reports',
        payload.kind,
        `Exported ${plural(rows.length, 'row')} (${payload.fromDateIst} to ${payload.toDateIst})`,
      );
      return { filename: `${payload.kind}_${payload.fromDateIst}_${payload.toDateIst}.csv`, headers, rows };
    });
  }

  // --- My Profile (mirrors api/src/routes/me.ts and GET /api/users/:id/profile) ---
  private profiles = new Map<string, StoredProfile>([[SAMPLE_PROFILE.userId, SAMPLE_PROFILE]]);

  // --- Account merge (docs/ACCOUNT_MERGE.md; rules in localMerge.ts, mirroring the Worker) ---
  /** Old email (canonical) of a merged-away account -> the account it now signs in to. */
  private emailAliases: Map<string, string> = this.seedDuplicatePair();

  /** Demo: Ananya Verma also signed up with a work address. Try Users → Merge accounts. Returns the empty alias map. */
  private seedDuplicatePair(): Map<string, string> {
    const id = 'usr_candidate_01_dup';
    this.users.set(id, {
      id,
      email: 'ananya.verma.work@example.com',
      fullName: 'Ananya Verma',
      role: 'CANDIDATE',
      emailVerified: true,
      status: 'ACTIVE',
      timezone: 'America/New_York',
      timezoneSource: 'manual',
      lastLoginAt: null,
      createdAt: '2026-02-01T00:00:00.000Z',
      updatedAt: '2026-02-01T00:00:00.000Z',
    });
    this.profiles.set(id, {
      ...SAMPLE_PROFILE,
      userId: id,
      headline: 'Frontend engineer (work account)',
      location: 'New York, USA',
      phone: null,
      skills: [{ name: 'React', level: 'ADVANCED' }],
      experience: [],
      education: [],
    });
    return new Map();
  }

  /** Sign-in and invite lookups also find an account by an alias (its merged-away old email). */
  protected override findUserByEmail(email: string): UserDTO | undefined {
    const direct = super.findUserByEmail(email);
    if (direct) return direct;
    const id = this.emailAliases.get(aliasKey(email));
    return id ? this.users.get(id) : undefined;
  }

  previewAccountMerge(token: string, keepId: string, removeId: string): Promise<ApiResult<MergePreviewDTO>> {
    return this.mergeCall(token, (actor) => planLocalMerge(this.mergeStore(), actor, keepId, removeId).preview);
  }

  mergeAccounts(token: string, payload: MergeAccountsPayload): Promise<ApiResult<MergeResultDTO>> {
    return this.mergeCall(token, (actor) => applyLocalMerge(this.mergeStore(), actor, payload));
  }

  private async mergeCall<T>(token: string, fn: (actor: UserDTO) => T): Promise<ApiResult<T>> {
    const requestId = createRequestId();
    const actor = this.resolveActor(token);
    if (!actor) return { ok: false, requestId, error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } };
    if (!hasPermission(actor.role, 'users.merge')) {
      return {
        ok: false,
        requestId,
        error: { code: 'FORBIDDEN', message: 'You do not have permission for this action.' },
      };
    }
    try {
      return { ok: true, requestId, data: fn(actor) };
    } catch (err) {
      if (!(err instanceof LocalMergeError)) throw err;
      return {
        ok: false,
        requestId,
        error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
      };
    }
  }

  private mergeStore(): LocalMergeStore {
    return {
      users: this.users,
      bookings: this.bookings,
      slots: this.slots,
      evaluations: this.evaluations,
      waitlists: this.waitlists,
      switchRequests: this.switchRequests,
      changeRequests: this.changeRequests,
      demos: this.demos,
      profiles: this.profiles as unknown as Map<string, LocalProfile>,
      aliases: this.emailAliases,
      settings: this.settings,
      closeBooking: (booking, reason) => void this.closeBooking(booking, 'CANCELLED', reason),
      revokeSessions: (userId) => this.revokeUserSessions(userId),
      dropChallenges: (email) => void this.challenges.delete(aliasKey(email)),
      audit: (actor, entityId, summary, diff) =>
        this.recordAudit(actor, 'users.merge', 'user', entityId, summary, diff),
    };
  }

  private withActor<T>(token: string, fn: (actor: UserDTO) => T): Promise<ApiResult<T>> {
    return this.guarded(token, 'results.view_own', fn); // every role holds results.view_own
  }

  private toProfileDTO(user: UserDTO, includePhone: boolean): UserProfileDTO {
    const stored = this.profiles.get(user.id);
    return {
      userId: user.id,
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      timezone: user.timezone,
      headline: stored?.headline ?? '',
      bio: stored?.bio ?? '',
      location: stored?.location ?? '',
      phone: includePhone ? (stored?.phone ?? null) : null,
      linkedinUrl: stored?.linkedinUrl ?? null,
      githubUrl: stored?.githubUrl ?? null,
      portfolioUrl: stored?.portfolioUrl ?? null,
      yearsExperience: stored?.yearsExperience ?? null,
      skills: copyList(stored?.skills),
      experience: copyList(stored?.experience),
      education: copyList(stored?.education),
      updatedAt: stored?.updatedAt ?? null,
    };
  }

  getMyProfile(token: string): Promise<ApiResult<UserProfileDTO>> {
    return this.withActor(token, (actor) => this.toProfileDTO(actor, true));
  }

  updateMyProfile(token: string, payload: UpdateMyProfilePayload): Promise<ApiResult<UserProfileDTO>> {
    return this.withActor(token, (actor) => {
      const result = validateMyProfile(payload);
      if (!result.ok) return fail('VALIDATION_ERROR', result.message);
      const { fullName, timezone, ...profile } = result.data;
      const user: UserDTO = { ...actor, fullName: fullName ?? actor.fullName, timezone: timezone ?? actor.timezone };
      if (timezone && !isSameTimeZone(timezone, actor.timezone)) user.timezoneSource = 'manual';
      this.users.set(user.id, user);
      this.profiles.set(user.id, { userId: user.id, ...profile, updatedAt: new Date().toISOString() });
      this.recordAudit(actor, 'profile.updateSelf', 'user_profile', actor.id, 'Updated own profile');
      return this.toProfileDTO(user, true);
    });
  }

  getUserProfile(token: string, userId: string): Promise<ApiResult<UserProfileDTO>> {
    return this.withActor(token, (actor) => {
      const admin = isAdminRole(actor.role);
      const self = actor.id === userId;
      if (!admin && !self && actor.role !== 'INTERVIEWER') {
        fail('FORBIDDEN', 'You do not have permission for this action.');
      }
      const target = this.users.get(userId);
      if (!admin && !self) {
        const assigned =
          target?.role === 'CANDIDATE' &&
          Array.from(this.bookings.values()).some(
            (b) => b.candidateId === target.id && b.interviewerId === actor.id && b.status !== 'CANCELLED',
          );
        if (!assigned) fail('FORBIDDEN', 'You can only view candidates assigned to you.');
      }
      if (!target) return fail('NOT_FOUND', 'User not found.');
      return this.toProfileDTO(target, admin || self);
    });
  }

  // --- Users page (mirrors GET /api/users/search, invite/bulk, resend, details, delete, detail) ---
  searchUsers(token: string, query: SearchUsersQuery): Promise<ApiResult<UserPageDTO>> {
    return this.guarded(token, 'users.manage', () => {
      const sort = query.sort ?? 'newest';
      if (!['newest', 'oldest', 'name', 'email', 'lastLogin'].includes(sort)) fail('VALIDATION_ERROR', 'Unknown sort.');
      const pageSize = Math.min(100, Math.max(1, Math.trunc(query.pageSize ?? 25) || 25));
      const page = Math.max(1, Math.trunc(query.page ?? 1) || 1);
      const search = (query.search ?? '').normalize('NFC').trim().toLowerCase().replace(/^@/, '').slice(0, 100);
      // Merged-away accounts are hidden unless asked for (like the Worker).
      const all = Array.from(this.users.values()).filter((u) => query.showMerged || !u.mergedIntoId);
      const counts: UserCountsDTO = {
        total: all.length,
        byRole: { FOUNDER: 0, CO_FOUNDER: 0, INTERVIEWER: 0, CANDIDATE: 0 },
        byStatus: { ACTIVE: 0, INVITED: 0, SUSPENDED: 0 },
      };
      for (const u of all) {
        counts.byRole[u.role] += 1;
        counts.byStatus[u.status] += 1;
      }
      const created = (u: UserDTO) => u.createdAt ?? '2026-01-01T00:00:00.000Z';
      const byId = (a: UserDTO, b: UserDTO) => a.id.localeCompare(b.id);
      const compare: Record<string, (a: UserDTO, b: UserDTO) => number> = {
        newest: (a, b) => created(b).localeCompare(created(a)) || byId(a, b),
        oldest: (a, b) => created(a).localeCompare(created(b)) || byId(a, b),
        name: (a, b) => a.fullName.toLowerCase().localeCompare(b.fullName.toLowerCase()) || byId(a, b),
        email: (a, b) => (a.email < b.email ? -1 : a.email > b.email ? 1 : 0), // binary, like SQLite
        lastLogin: (a, b) =>
          (a.lastLoginAt ? 0 : 1) - (b.lastLoginAt ? 0 : 1) ||
          (b.lastLoginAt ?? '').localeCompare(a.lastLoginAt ?? '') ||
          byId(a, b),
      };
      const matching = all
        .filter((u) => {
          if (query.role && query.role !== 'ALL' && u.role !== query.role) return false;
          if (query.status && query.status !== 'ALL' && u.status !== query.status) return false;
          return !search || [u.email, u.fullName, u.username ?? ''].some((v) => v.toLowerCase().includes(search));
        })
        .sort(compare[sort]);
      const items = matching.slice((page - 1) * pageSize, page * pageSize).map((u) => ({ ...u }));
      return { items, total: matching.length, page, pageSize, counts };
    });
  }

  bulkInviteUsers(token: string, payload: BulkInvitePayload): Promise<ApiResult<BulkInviteResultDTO>> {
    return this.guarded(token, 'users.manage', (actor) => {
      if (!(['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'] as const).includes(payload.role)) {
        fail('VALIDATION_ERROR', 'Choose a role.');
      }
      if (actor.role === 'CO_FOUNDER' && payload.role === 'FOUNDER') {
        fail('FORBIDDEN', 'Only a Founder can invite another Founder.');
      }
      if (!Array.isArray(payload.invites) || payload.invites.length === 0) {
        fail('VALIDATION_ERROR', 'Add at least one person to invite.');
      }
      if (payload.invites.length > BULK_INVITE_MAX) {
        fail('VALIDATION_ERROR', `Invite at most ${BULK_INVITE_MAX} people at a time.`);
      }
      const results: BulkInviteResultDTO['results'] = [];
      const seen = new Set<string>();
      for (const item of payload.invites) {
        const email = validateEmailAddress(item?.email);
        if (!email.ok) {
          results.push({
            email: String(item?.email ?? ''),
            fullName: String(item?.fullName ?? ''),
            outcome: 'INVALID',
            message: email.message,
          });
          continue;
        }
        const name = validatePersonName(item?.fullName, 'Name');
        if (!name.ok) {
          results.push({
            email: email.value,
            fullName: String(item?.fullName ?? ''),
            outcome: 'INVALID',
            message: name.message,
          });
          continue;
        }
        if (seen.has(email.value)) {
          results.push({ email: email.value, fullName: name.value, outcome: 'INVALID', message: 'Listed twice.' });
          continue;
        }
        seen.add(email.value);
        const existing = this.findUserByEmail(email.value);
        if (existing) {
          const canResend = existing.status === 'INVITED' && (existing.role !== 'FOUNDER' || actor.role === 'FOUNDER');
          const refused = canResend ? this.resendInviteTo(actor, existing) : this.existsMessage(existing);
          results.push({
            email: email.value,
            fullName: existing.fullName,
            outcome: refused ? 'EXISTS' : 'RESENT',
            userId: existing.id,
            ...(refused ? { message: refused } : {}),
          });
          continue;
        }
        const user = this.createInvitedUser(actor, email.value, name.value, payload.role, IST_ZONE, true);
        results.push({ email: email.value, fullName: name.value, outcome: 'INVITED', userId: user.id });
      }
      const count = (o: string) => results.filter((r) => r.outcome === o).length;
      return {
        results,
        invited: count('INVITED'),
        resent: count('RESENT'),
        failed: count('EXISTS') + count('INVALID'),
      };
    });
  }

  resendInvite(token: string, userId: string): Promise<ApiResult<InviteUserResultDTO>> {
    return this.guarded(token, 'users.manage', (actor) => {
      const target = this.users.get(userId);
      if (!target) return fail('NOT_FOUND', 'User not found.');
      if (target.role === 'FOUNDER' && actor.role !== 'FOUNDER') {
        fail('FORBIDDEN', 'Only a Founder can change a Founder account.');
      }
      if (target.status !== 'INVITED') {
        fail('CONFLICT', `${target.email} is ${target.status.toLowerCase()}; only pending invites can be re-sent.`);
      }
      const refused = this.resendInviteTo(actor, target);
      if (refused) fail('RATE_LIMITED', refused);
      return { ...target, inviteResent: true };
    });
  }

  revokeInvite(token: string, userId: string): Promise<ApiResult<{ id: string; removed: true }>> {
    return this.guarded(token, 'users.manage', (actor) => {
      const target = this.users.get(userId);
      if (!target) return fail('NOT_FOUND', 'User not found.');
      const denied = this.checkModifyTarget(actor, target, undefined, 'SUSPENDED');
      if (denied) {
        fail(denied.error.code, target.id === actor.id ? 'You cannot remove your own account.' : denied.error.message);
      }
      const hasHistory = Array.from(this.bookings.values()).some(
        (b) => b.candidateId === target.id || b.interviewerId === target.id,
      );
      if (target.status !== 'INVITED' || target.lastLoginAt) {
        fail('CONFLICT', 'Only a pending invite can be removed. Suspend this account instead; its history is kept.');
      }
      if (hasHistory) fail('CONFLICT', 'This account already has history (bookings or sessions). Suspend it instead.');
      this.users.delete(target.id);
      for (const n of this.notifications.values()) {
        if (n.template === 'user.invited' && n.status === 'PENDING' && n.recipientEmail === target.email) {
          this.notifications.set(n.id, { ...n, status: 'DEAD_LETTER', lastError: 'Invite revoked' });
        }
      }
      this.recordAudit(actor, 'users.revokeInvite', 'user', target.id, `Revoked the invite for ${target.email}`, {
        before: { email: target.email, fullName: target.fullName, role: target.role, status: target.status },
      });
      return { id: target.id, removed: true as const };
    });
  }

  /** Mirrors POST /api/users/:id/clear-username (api/src/routes/users.ts): same checks, same messages. */
  clearUsername(token: string, userId: string): Promise<ApiResult<UserDTO>> {
    return this.guarded(token, 'users.clear_username', (actor) => {
      const target = this.users.get(userId);
      if (!target) return fail('NOT_FOUND', 'User not found.');
      if (target.mergedIntoId) {
        fail('CONFLICT', 'This account was merged into another account and can no longer be changed.');
      }
      const previous = target.username;
      if (!previous) return fail('CONFLICT', 'This account has no username to clear.');
      // usernameChangeableAt is kept: clearing never hands out an extra early change.
      const next: UserDTO = { ...target, username: null, updatedAt: new Date().toISOString() };
      this.users.set(next.id, next);
      this.recordAudit(
        actor,
        'users.clearUsername',
        'user',
        next.id,
        `Cleared the username @${previous} of ${next.email}`,
        { before: { username: previous }, after: { username: null } },
      );
      return { ...next };
    });
  }

  updateUserDetails(token: string, payload: UpdateUserDetailsPayload): Promise<ApiResult<UserDTO>> {
    return this.guarded(token, 'users.manage', (actor) => {
      const target = this.users.get(payload.userId);
      if (!target) return fail('NOT_FOUND', 'User not found.');
      if (target.role === 'FOUNDER' && actor.role !== 'FOUNDER') {
        fail('FORBIDDEN', 'Only a Founder can change a Founder account.');
      }
      const next: UserDTO = { ...target };
      const before: Record<string, string> = {};
      const after: Record<string, string> = {};
      if (payload.fullName !== undefined) {
        const name = validatePersonName(payload.fullName, 'Full name');
        if (!name.ok) fail('VALIDATION_ERROR', name.message);
        if (name.value !== target.fullName) {
          before.fullName = target.fullName;
          next.fullName = after.fullName = name.value;
        }
      }
      if (payload.email !== undefined) {
        const email = validateEmailAddress(payload.email);
        if (!email.ok) return fail('VALIDATION_ERROR', email.message);
        if (email.value !== target.email) {
          if (target.id === actor.id)
            fail('FORBIDDEN', 'You cannot change your own email here. Ask another administrator.');
          const taken = this.findUserByEmail(email.value);
          if (taken && taken.id !== target.id) fail('CONFLICT', this.existsMessage(taken));
          before.email = target.email;
          next.email = after.email = email.value;
          next.emailVerified = false;
        }
      }
      if (!Object.keys(after).length) return { ...target };
      this.users.set(next.id, next);
      if (after.email) {
        this.revokeUserSessions(next.id);
        if (next.status === 'INVITED') this.enqueue('EMAIL', 'user.invited', `${next.id}|${Date.now()}`, next.email);
      }
      const summary = after.email
        ? `Changed ${target.email} email to ${after.email}`
        : `Renamed ${target.email} to "${after.fullName}"`;
      this.recordAudit(actor, 'users.updateDetails', 'user', next.id, summary, { before, after });
      return { ...next };
    });
  }

  getUserDetail(token: string, userId: string): Promise<ApiResult<UserDetailDTO>> {
    return this.guarded(token, 'users.manage', () => {
      const user = this.users.get(userId);
      if (!user) return fail('NOT_FOUND', 'User not found.');
      const bookings = Array.from(this.bookings.values()).filter(
        (b) => b.candidateId === userId || b.interviewerId === userId,
      );
      const bookingIds = new Set(bookings.filter((b) => b.candidateId === userId).map((b) => b.id));
      const evaluations = Array.from(this.evaluations.values()).filter(
        (e) => e.interviewerId === userId || bookingIds.has(e.bookingId),
      ).length;
      return {
        user: { ...user },
        aliases: [...this.emailAliases].filter(([, id]) => id === userId).map(([email]) => email),
        profile: this.toProfileDTO(user, true),
        stats: { bookingsTotal: bookings.length, upcomingBookings: this.upcomingBookingCount(userId), evaluations },
        audit: this.auditEvents
          .filter((a) => a.entityType === 'user' && a.entityId === userId)
          .slice(0, 50)
          .map((a) => ({ ...a, diff: { ...(this.auditDiffs.get(a.id) ?? {}) } })),
      };
    });
  }

  // ── Access requests (mirrors api/src/routes/access-requests.ts; no Google and no bot checks in the demo) ──

  private accessStatus(): AccessRequestStatusDTO {
    const base: AccessRequestStatusDTO = {
      state: 'NEEDS_VERIFICATION',
      email: null,
      fullName: '',
      source: null,
      message: '',
      submittedAt: null,
      decidedAt: null,
      decisionNote: null,
      retryAfter: null,
      turnstileSiteKey: null,
      minFillSeconds: 0,
    };
    if (this.settings.registrationMode === 'OPEN_SELF_SIGNUP') return { ...base, state: 'OPEN' };
    const proof = this.accessProof;
    if (!proof) return base;
    const verified = { ...base, email: proof.email, source: proof.source };
    if (this.findUserByEmail(proof.email)) return { ...verified, state: 'REGISTERED' };
    const mine = Array.from(this.accessRequests.values()).filter((r) => r.email === proof.email);
    const pending = mine.find((r) => r.status === 'PENDING');
    if (pending) {
      return {
        ...verified,
        state: 'PENDING',
        fullName: pending.fullName,
        message: pending.message,
        submittedAt: pending.createdAt,
      };
    }
    const cooldownMs = DENIAL_COOLDOWN_DAYS * 86_400_000;
    const denied = mine
      .filter((r) => r.status === 'DENIED' && r.decidedAt && Date.now() - Date.parse(r.decidedAt) < cooldownMs)
      .sort((a, b) => b.decidedAt!.localeCompare(a.decidedAt!))[0];
    if (denied) {
      return {
        ...verified,
        state: 'DENIED',
        decidedAt: denied.decidedAt,
        decisionNote: denied.noteShared && denied.decisionNote ? denied.decisionNote : null,
        retryAfter: new Date(Date.parse(denied.decidedAt!) + cooldownMs).toISOString(),
      };
    }
    if (this.pendingAccessCount() >= MAX_PENDING_REQUESTS) return { ...verified, state: 'CLOSED' };
    return { ...verified, state: 'FORM' };
  }

  private pendingAccessCount(): number {
    return Array.from(this.accessRequests.values()).filter((r) => r.status === 'PENDING').length;
  }

  private publicCall<T>(fn: () => T): Promise<ApiResult<T>> {
    const requestId = createRequestId();
    try {
      return Promise.resolve({ ok: true, requestId, data: fn() });
    } catch (err) {
      if (err instanceof ApiFailure) {
        return Promise.resolve({ ok: false, requestId, error: { code: err.code, message: err.message } });
      }
      throw err;
    }
  }

  getAccessRequestStatus(): Promise<ApiResult<AccessRequestStatusDTO>> {
    return this.publicCall(() => this.accessStatus());
  }

  requestAccessCode(payload: RequestOtpPayload): Promise<ApiResult<RequestOtpResponse>> {
    return this.publicCall(() => {
      const email = validateEmailAddress(payload.email);
      if (!email.ok) return fail('VALIDATION_ERROR', email.message);
      // Same answer for every address, like the Worker; only strangers get a usable code.
      const code = String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
      const user = this.findUserByEmail(email.value);
      if (!user) this.accessCodes.set(email.value, { code, expiresAt: Date.now() + 600_000, attempts: 0 });
      return { sent: true, expiresInSeconds: 600, devPreviewCode: user ? undefined : code };
    });
  }

  verifyAccessCode(payload: VerifyAccessCodePayload): Promise<ApiResult<AccessRequestStatusDTO>> {
    return this.publicCall(() => {
      const email = validateEmailAddress(payload.email);
      if (!email.ok || !/^\d{6}$/.test(payload.code.trim())) {
        return fail('VALIDATION_ERROR', 'Enter a valid email and 6-digit code.');
      }
      const entry = this.accessCodes.get(email.value);
      if (!entry || entry.expiresAt < Date.now())
        return fail('UNAUTHORIZED', 'Verification code is invalid or expired.');
      if (entry.attempts >= 5) return fail('RATE_LIMITED', 'Too many invalid attempts. Request a new code.');
      entry.attempts += 1;
      if (entry.code !== payload.code.trim()) return fail('UNAUTHORIZED', 'Incorrect verification code.');
      this.accessCodes.delete(email.value);
      this.accessProof = { email: email.value, source: 'EMAIL_CODE' };
      return this.accessStatus();
    });
  }

  submitAccessRequest(payload: SubmitAccessRequestPayload): Promise<ApiResult<AccessRequestStatusDTO>> {
    return this.publicCall(() => {
      const proof = this.accessProof;
      if (!proof) {
        return fail('UNAUTHORIZED', 'Your email confirmation expired. Confirm your email again to send a request.');
      }
      if (payload.website?.trim()) return { ...this.accessStatus(), state: 'PENDING' as const };
      if (payload.consent !== true) return fail('VALIDATION_ERROR', 'Please confirm the consent checkbox.');
      const name = validatePersonName(payload.fullName, 'Full name');
      if (!name.ok) return fail('VALIDATION_ERROR', name.message);
      const message = sanitizePlainText(payload.message ?? '', Number.POSITIVE_INFINITY);
      if (charCount(message) > ACCESS_MESSAGE_MAX) {
        return fail('VALIDATION_ERROR', `Keep the message under ${ACCESS_MESSAGE_MAX} characters.`);
      }
      const status = this.accessStatus();
      if (status.state !== 'FORM' && status.state !== 'PENDING') return status;
      const now = new Date().toISOString();
      const pending = Array.from(this.accessRequests.values()).find(
        (r) => r.email === proof.email && r.status === 'PENDING',
      );
      if (pending) {
        Object.assign(pending, { fullName: name.value, message, updatedAt: now, submitCount: pending.submitCount + 1 });
      } else {
        const id = newId('acr');
        this.accessRequests.set(id, {
          id,
          email: proof.email,
          fullName: name.value,
          message,
          source: proof.source,
          status: 'PENDING',
          requestedRole: 'CANDIDATE',
          grantedRole: null,
          userId: null,
          decidedBy: null,
          decidedByName: null,
          decidedAt: null,
          decisionNote: '',
          noteShared: false,
          submitCount: 1,
          createdAt: now,
          updatedAt: now,
        });
        this.recordAudit(SYSTEM_ACTOR, 'request.submitted', 'access_request', id, `Access request from ${proof.email}`);
      }
      return this.accessStatus();
    });
  }

  listAccessRequests(token: string, query: AccessRequestQuery): Promise<ApiResult<AccessRequestPageDTO>> {
    return this.guarded(token, 'users.manage', () => {
      const status = query.status ?? 'ALL';
      if (status !== 'ALL' && !ACCESS_REQUEST_STATUSES.includes(status))
        fail('VALIDATION_ERROR', 'Unknown status filter.');
      const pageSize = Math.min(100, Math.max(1, Math.trunc(query.pageSize ?? 25) || 25));
      const page = Math.max(1, Math.trunc(query.page ?? 1) || 1);
      const search = (query.search ?? '').normalize('NFC').trim().toLowerCase().slice(0, 100);
      const all = Array.from(this.accessRequests.values());
      const counts = Object.fromEntries(ACCESS_REQUEST_STATUSES.map((s) => [s, 0])) as Record<
        AccessRequestStatus,
        number
      >;
      for (const r of all) counts[r.status] += 1;
      const matching = all
        .filter((r) => status === 'ALL' || r.status === status)
        .filter((r) => !search || r.email.includes(search) || r.fullName.toLowerCase().includes(search))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      return {
        items: matching.slice((page - 1) * pageSize, page * pageSize).map((r) => ({ ...r })),
        total: matching.length,
        page,
        pageSize,
        counts,
      };
    });
  }

  getAccessRequestSummary(token: string): Promise<ApiResult<{ pending: number }>> {
    return this.guarded(token, 'users.manage', () => ({ pending: this.pendingAccessCount() }));
  }

  private decideAccess(
    actor: UserDTO,
    id: string,
    decide: (r: AccessRequestDTO, now: string) => void,
  ): AccessRequestDTO {
    const r = this.accessRequests.get(id);
    if (!r) return fail('NOT_FOUND', 'Access request not found.');
    if (r.status !== 'PENDING') {
      const by = r.decidedByName ? ` by ${r.decidedByName}` : '';
      return fail('CONFLICT', `This request was already ${r.status.toLowerCase()}${by}.`);
    }
    const now = new Date().toISOString();
    decide(r, now);
    Object.assign(r, { decidedBy: actor.id, decidedByName: actor.fullName, decidedAt: now, updatedAt: now });
    return { ...r };
  }

  private approveOne(actor: UserDTO, id: string, role: UserDTO['role']): AccessRequestDTO {
    if (role === 'FOUNDER' && actor.role !== 'FOUNDER') fail('FORBIDDEN', 'Only a Founder can grant the Founder role.');
    const r = this.accessRequests.get(id);
    const existing = r && this.findUserByEmail(r.email);
    if (r && r.status === 'PENDING' && existing) {
      this.decideAccess(actor, id, (req) => Object.assign(req, { status: 'APPROVED', userId: existing.id }));
      return fail('CONFLICT', `${r.email} already has an account, so the request was closed.`);
    }
    return this.decideAccess(actor, id, (req) => {
      const user = this.createInvitedUser(actor, req.email, req.fullName, role, IST_ZONE);
      user.emailVerified = true;
      Object.assign(req, { status: 'APPROVED', grantedRole: role, userId: user.id });
      this.recordAudit(
        actor,
        'request.approved',
        'access_request',
        id,
        `Approved the access request from ${req.email} as ${role}`,
      );
    });
  }

  private denyOne(actor: UserDTO, id: string, note: string, includeNote: boolean): AccessRequestDTO {
    return this.decideAccess(actor, id, (req) => {
      Object.assign(req, { status: 'DENIED', decisionNote: note, noteShared: includeNote && !!note });
      this.enqueue('EMAIL', 'access_request.denied', id, req.email);
      this.recordAudit(actor, 'request.denied', 'access_request', id, `Denied the access request from ${req.email}`);
    });
  }

  private readNote(raw: unknown): string {
    const note = sanitizePlainText(raw ?? '', Number.POSITIVE_INFINITY);
    if (charCount(note) > DECISION_NOTE_MAX)
      fail('VALIDATION_ERROR', `Keep the note under ${DECISION_NOTE_MAX} characters.`);
    return note;
  }

  approveAccessRequest(token: string, payload: ApproveAccessRequestPayload): Promise<ApiResult<AccessRequestDTO>> {
    return this.guarded(token, 'users.manage', (actor) => this.approveOne(actor, payload.requestId, payload.role));
  }

  denyAccessRequest(token: string, payload: DenyAccessRequestPayload): Promise<ApiResult<AccessRequestDTO>> {
    return this.guarded(token, 'users.manage', (actor) =>
      this.denyOne(actor, payload.requestId, this.readNote(payload.note), payload.includeNote === true),
    );
  }

  bulkDecideAccessRequests(
    token: string,
    payload: BulkDecideAccessRequestsPayload,
  ): Promise<ApiResult<BulkDecisionResultDTO>> {
    return this.guarded(token, 'users.manage', (actor) => {
      if (!payload.ids.length) fail('VALIDATION_ERROR', 'Select at least one request.');
      if (payload.ids.length > BULK_DECIDE_MAX)
        fail('VALIDATION_ERROR', `Decide at most ${BULK_DECIDE_MAX} requests at a time.`);
      const note = payload.action === 'deny' ? this.readNote(payload.note) : '';
      const results: BulkDecisionResultDTO['results'] = [];
      for (const id of new Set(payload.ids)) {
        try {
          if (payload.action === 'approve') this.approveOne(actor, id, payload.role ?? 'CANDIDATE');
          else this.denyOne(actor, id, note, payload.includeNote === true);
          results.push({ id, outcome: payload.action === 'approve' ? 'APPROVED' : 'DENIED' });
        } catch (err) {
          if (!(err instanceof ApiFailure)) throw err;
          const outcome: BulkDecisionOutcome =
            err.code === 'NOT_FOUND' ? 'NOT_FOUND' : err.code === 'FORBIDDEN' ? 'FORBIDDEN' : 'CONFLICT';
          results.push({ id, outcome, message: err.message });
        }
      }
      const n = (o: BulkDecisionOutcome) => results.filter((r) => r.outcome === o).length;
      return {
        results,
        approved: n('APPROVED'),
        denied: n('DENIED'),
        failed: results.length - n('APPROVED') - n('DENIED'),
      };
    });
  }
}

/** Stands in for the Worker's 'system' actor on requester-side audit entries. */
const SYSTEM_ACTOR = { id: 'system', role: 'SYSTEM' } as unknown as UserDTO;

const SEED_TIME = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
const SEED_ACCESS_REQUESTS: AccessRequestDTO[] = [
  {
    id: 'acr_seed_01',
    email: 'meera.iyer@example.com',
    fullName: 'Meera Iyer',
    message: 'Final-year CS student. A friend in the last batch recommended the mock interviews.',
    source: 'GOOGLE',
    requestedRole: 'CANDIDATE',
    createdAt: SEED_TIME(3),
    updatedAt: SEED_TIME(3),
  },
  {
    id: 'acr_seed_02',
    email: 'tomas.berg@example.com',
    fullName: 'Tomás Berg',
    message: '',
    source: 'EMAIL_CODE',
    requestedRole: 'CANDIDATE',
    createdAt: SEED_TIME(26),
    updatedAt: SEED_TIME(26),
  },
].map((r) => ({
  ...r,
  source: r.source as AccessRequestDTO['source'],
  requestedRole: r.requestedRole as AccessRequestDTO['requestedRole'],
  status: 'PENDING' as const,
  grantedRole: null,
  userId: null,
  decidedBy: null,
  decidedByName: null,
  decidedAt: null,
  decisionNote: '',
  noteShared: false,
  submitCount: 1,
}));

type StoredProfile = Omit<UserProfileDTO, 'fullName' | 'email' | 'role' | 'timezone' | 'updatedAt'> & {
  updatedAt: string;
};

/** Dev Patel (assigned to the demo interviewer) has a filled-in profile so "View profile" shows something. */
const SAMPLE_PROFILE: StoredProfile = {
  userId: 'usr_candidate_02',
  headline: 'Backend engineer moving into distributed systems',
  bio: 'Three years building payment APIs. Preparing for senior backend interviews.',
  location: 'London, UK',
  phone: '+442079460000',
  linkedinUrl: 'https://www.linkedin.com/in/example',
  githubUrl: 'https://github.com/example',
  portfolioUrl: null,
  yearsExperience: 3,
  skills: [
    { name: 'Go', level: 'ADVANCED' },
    { name: 'PostgreSQL', level: 'INTERMEDIATE' },
    { name: 'System design', level: 'BEGINNER' },
  ],
  experience: [
    {
      company: 'Example Payments',
      title: 'Software Engineer',
      startDate: '2023-02',
      endDate: null,
      description: 'Payment APIs and ledger services.',
    },
  ],
  education: [
    { institution: 'University of Example', degree: 'BSc', field: 'Computer Science', startYear: 2019, endYear: 2022 },
  ],
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const copyList = <T>(list: T[] | undefined): T[] => (list ? (JSON.parse(JSON.stringify(list)) as T[]) : []);
