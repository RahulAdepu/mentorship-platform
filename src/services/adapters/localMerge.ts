// Account merge for the local demo backend (VITE_API_MODE=local). Mirrors api/src/services/merge.ts:
// same blockers, conflict rules, profile rule, aliases and retirement of the duplicate
// (docs/ACCOUNT_MERGE.md). In memory, so "atomic" is simply: validate everything, then apply.
import { normalizeEmail } from '@/lib/validators';
import { ROLE_LABELS } from '@/lib/rbac';
import type {
  ChangeRequestRecord,
  EvaluationRecord,
  InterviewSlotRecord,
  PlatformSettings,
  SlotSwitchRequestRecord,
  TechnicalDemoRecord,
  UserDTO,
  WaitlistRecord,
} from '@/types/domain';
import type { ApiErrorCode } from '@/services/contract';
import type { LocalBookingRecord } from './localCoreAdapter';
import {
  MERGE_BLOCKER_TEXT,
  PROFILE_MERGE_FIELDS,
  parseProfileChoices,
  profileFieldDiffs,
  rangesOverlap,
  resolveProfileChoices,
  roleMismatchMessage,
  tombstoneEmail,
  type MergeAccountSummaryDTO,
  type MergeAccountsPayload,
  type MergeBlockerDTO,
  type MergeConflictDTO,
  type MergeMoveDTO,
  type MergePreviewDTO,
  type MergeResultDTO,
  type MergeUserDTO,
  type ProfileMergeField,
} from '../../../shared/merge';

export type LocalProfile = Partial<Record<ProfileMergeField, unknown>> & { userId: string; updatedAt: string };

export interface LocalMergeStore {
  users: Map<string, UserDTO>;
  bookings: Map<string, LocalBookingRecord>;
  slots: Map<string, InterviewSlotRecord>;
  evaluations: Map<string, EvaluationRecord>;
  waitlists: Map<string, WaitlistRecord>;
  switchRequests: Map<string, SlotSwitchRequestRecord>;
  changeRequests: Map<string, ChangeRequestRecord>;
  demos: Map<string, TechnicalDemoRecord>;
  profiles: Map<string, LocalProfile>;
  /** alias email (canonical) -> user id */
  aliases: Map<string, string>;
  settings: PlatformSettings;
  closeBooking(booking: LocalBookingRecord, reason: string): void;
  revokeSessions(userId: string): number;
  dropChallenges(email: string): void;
  audit(actor: UserDTO, entityId: string, summary: string, diff: Record<string, unknown>): void;
}

export class LocalMergeError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: { preview: MergePreviewDTO },
  ) {
    super(message);
  }
}

const OPEN_SWITCH = ['PENDING', 'COUNTERPARTY_ACCEPTED'];
const ACTIVE_WAITLIST = ['WAITING', 'OFFERED'];
const versionOf = (u: UserDTO) => u.updatedAt ?? u.createdAt ?? 'initial';
const toMergeUser = (u: UserDTO): MergeUserDTO => ({
  ...u,
  mergedIntoId: u.mergedIntoId ?? null,
  mergedAt: u.mergedAt ?? null,
});

interface LocalPlan {
  preview: MergePreviewDTO;
  keep: UserDTO;
  remove: UserDTO;
  cancel: string[];
  cancelWaitlist: string[];
  closeSwitch: string[];
  profileMode: 'none' | 'move' | 'merge';
}

export function planLocalMerge(store: LocalMergeStore, actor: UserDTO, keepId: string, removeId: string): LocalPlan {
  const keep = store.users.get(keepId);
  const remove = store.users.get(removeId);
  if (!keep || !remove) throw new LocalMergeError('NOT_FOUND', 'One of the accounts was not found.');
  const same = keepId === removeId;
  const now = new Date().toISOString();
  const slotOf = (b: LocalBookingRecord) => store.slots.get(b.slotId);
  const bookings = Array.from(store.bookings.values()).filter(
    (b) =>
      [keepId, removeId].includes(b.candidateId) || (!!b.interviewerId && [keepId, removeId].includes(b.interviewerId)),
  );

  const blockers: MergeBlockerDTO[] = [];
  if (same) blockers.push({ code: 'SAME_ACCOUNT', message: MERGE_BLOCKER_TEXT.SAME_ACCOUNT });
  if (remove.role === 'FOUNDER') blockers.push({ code: 'FOUNDER', message: MERGE_BLOCKER_TEXT.FOUNDER });
  if (remove.id === actor.id)
    blockers.push({ code: 'ACTOR_IS_DUPLICATE', message: MERGE_BLOCKER_TEXT.ACTOR_IS_DUPLICATE });
  if (keep.mergedIntoId || remove.mergedIntoId)
    blockers.push({ code: 'ALREADY_MERGED', message: MERGE_BLOCKER_TEXT.ALREADY_MERGED });
  if (!same && keep.role !== remove.role) {
    blockers.push({ code: 'ROLE_MISMATCH', message: roleMismatchMessage(keep.role, remove.role, ROLE_LABELS) });
  }
  const evals = Array.from(store.evaluations.values());
  const sameBooking = evals.filter(
    (e) => e.interviewerId === removeId && evals.some((k) => k.bookingId === e.bookingId && k.interviewerId === keepId),
  );
  if (!same && sameBooking.length) {
    blockers.push({
      code: 'EVALUATION_SAME_BOOKING',
      message: `Both accounts wrote a scorecard for the same interview (${sameBooking.length}). Delete or reassign one of them first; scorecards are never merged automatically.`,
    });
  }

  const conflicts: MergeConflictDTO[] = [];
  const cancel = new Set<string>();
  const when = (b: LocalBookingRecord) => `${(slotOf(b)?.startUtc ?? '').slice(0, 16).replace('T', ' ')} UTC`;
  if (!same) {
    const byStart = (a: LocalBookingRecord, b: LocalBookingRecord) =>
      (slotOf(a)?.startUtc ?? '').localeCompare(slotOf(b)?.startUtc ?? '');
    const keepConfirmed = bookings.filter((b) => b.candidateId === keepId && b.status === 'CONFIRMED');
    const removeConfirmed = bookings
      .filter((b) => b.candidateId === removeId && b.status === 'CONFIRMED')
      .sort(byStart);
    for (const r of removeConfirmed) {
      const rs = slotOf(r);
      if (keepConfirmed.some((k) => k.slotId === r.slotId)) {
        cancel.add(r.id);
        conflicts.push({
          kind: 'BOOKING_SAME_SLOT',
          message: `Both accounts hold a confirmed booking in the same slot (${when(r)}).`,
          resolution: "The duplicate's booking is cancelled; the kept account's booking stays.",
          entityId: r.id,
        });
        continue;
      }
      if (rs && rs.endUtc > now) {
        const clash = keepConfirmed.some((k) => {
          const ks = slotOf(k);
          return !!ks && ks.endUtc > now && rangesOverlap(ks.startUtc, ks.endUtc, rs.startUtc, rs.endUtc);
        });
        if (clash) {
          cancel.add(r.id);
          conflicts.push({
            kind: 'BOOKING_SAME_TIME',
            message: `Both accounts have a confirmed booking at the same time (${when(r)}).`,
            resolution: "The duplicate's booking is cancelled; the kept account's booking stays.",
            entityId: r.id,
          });
        }
      }
    }
    const limit = Math.max(1, Number(store.settings.maxActiveBookingsPerCandidate) || 1);
    let room = Math.max(0, limit - keepConfirmed.filter((b) => (slotOf(b)?.endUtc ?? '') > now).length);
    for (const b of removeConfirmed.filter((x) => !cancel.has(x.id) && (slotOf(x)?.endUtc ?? '') > now)) {
      if (room > 0) {
        room -= 1;
        continue;
      }
      cancel.add(b.id);
      conflicts.push({
        kind: 'BOOKING_LIMIT',
        message: `Moving the booking at ${when(b)} would exceed the limit of ${limit} active ${limit === 1 ? 'booking' : 'bookings'} per candidate.`,
        resolution:
          "The duplicate's booking is cancelled (the kept account's bookings, then the earliest moved ones, are kept).",
        entityId: b.id,
      });
    }
    for (const b of bookings) {
      const pair = [b.candidateId, b.interviewerId];
      if (pair.includes(keepId) && pair.includes(removeId)) {
        conflicts.push({
          kind: 'SELF_INTERVIEW',
          message: `A booking (${when(b)}) has one account as candidate and the other as interviewer; after the merge the person would interview themselves.`,
          resolution: 'Kept as it is. Assign another interviewer from Bookings.',
          entityId: b.id,
        });
      }
    }
  }
  const closeSwitch = Array.from(store.switchRequests.values()).filter(
    (s) =>
      OPEN_SWITCH.includes(s.status) &&
      (cancel.has(s.requesterBookingId) || (!!s.counterpartyBookingId && cancel.has(s.counterpartyBookingId))),
  );
  for (const s of closeSwitch) {
    conflicts.push({
      kind: 'SWITCH_REQUEST_CLOSED',
      message: 'An open slot switch request involves a booking that the merge cancels.',
      resolution: cancel.has(s.requesterBookingId) ? 'The switch request is cancelled.' : 'The swap request expires.',
      entityId: s.id,
    });
  }
  const waitlists = Array.from(store.waitlists.values()).filter((w) => ACTIVE_WAITLIST.includes(w.status));
  const keepDates = new Set(waitlists.filter((w) => w.candidateId === keepId).map((w) => w.targetDateIst));
  const cancelWaitlist = same
    ? []
    : waitlists.filter((w) => w.candidateId === removeId && keepDates.has(w.targetDateIst));
  for (const w of cancelWaitlist) {
    conflicts.push({
      kind: 'WAITLIST_SAME_DATE',
      message: `Both accounts are on the waitlist for ${w.targetDateIst}.`,
      resolution: "The duplicate's waitlist entry is cancelled; the kept account keeps its place.",
      entityId: w.id,
    });
  }
  const slots = Array.from(store.slots.values());
  const dupSlots = same
    ? 0
    : slots.filter((s) => s.assignedInterviewerIds.includes(keepId) && s.assignedInterviewerIds.includes(removeId))
        .length;
  if (dupSlots) {
    conflicts.push({
      kind: 'SLOT_ASSIGNMENT_DUPLICATE',
      message: `Both accounts are assigned to the same ${dupSlots === 1 ? 'slot' : `${dupSlots} slots`}.`,
      resolution: "The duplicate's assignment is dropped (the kept account stays assigned).",
    });
  }

  const keepProfile = store.profiles.get(keepId);
  const removeProfile = store.profiles.get(removeId);
  const profileMode: LocalPlan['profileMode'] = !removeProfile || same ? 'none' : keepProfile ? 'merge' : 'move';
  const fields = profileMode === 'merge' ? profileFieldDiffs(keepProfile!, removeProfile!) : [];
  if (profileMode === 'merge') {
    conflicts.push({
      kind: 'PROFILE_BOTH',
      message: 'Both accounts have a profile.',
      resolution:
        "The kept account's values are used; empty ones are filled from the duplicate. You can choose per field.",
    });
  }

  const moves: MergeMoveDTO[] = [];
  const add = (key: string, label: string, count: number) => count && moves.push({ key, label, count });
  if (!same) {
    const all = Array.from(store.bookings.values());
    add(
      'slot_interviewers.interviewer_id',
      'Slot assignments',
      slots.filter((s) => s.assignedInterviewerIds.includes(removeId)).length,
    );
    add('bookings.candidate_id', 'Bookings (as candidate)', all.filter((b) => b.candidateId === removeId).length);
    add('bookings.interviewer_id', 'Bookings (as interviewer)', all.filter((b) => b.interviewerId === removeId).length);
    add('evaluations.interviewer_id', 'Scorecards written', evals.filter((e) => e.interviewerId === removeId).length);
    add('evaluations.published_by', 'Scorecards published', evals.filter((e) => e.publishedBy === removeId).length);
    add(
      'waitlists.candidate_id',
      'Waitlist entries',
      Array.from(store.waitlists.values()).filter((w) => w.candidateId === removeId).length,
    );
    const switches = Array.from(store.switchRequests.values());
    add(
      'slot_switch_requests.requester_id',
      'Slot switch requests',
      switches.filter((s) => s.requesterId === removeId).length,
    );
    add(
      'slot_switch_requests.reviewed_by',
      'Switch requests reviewed',
      switches.filter((s) => s.reviewedBy === removeId).length,
    );
    const crs = Array.from(store.changeRequests.values());
    add('change_requests.requested_by', 'Change requests raised', crs.filter((r) => r.requestedBy === removeId).length);
    add('change_requests.assigned_to', 'Change requests assigned', crs.filter((r) => r.assignedTo === removeId).length);
    const demos = Array.from(store.demos.values());
    add('technical_demos.presenter_id', 'Demos presented', demos.filter((d) => d.presenterId === removeId).length);
    add('technical_demos.attendee_ids', 'Demos attended', demos.filter((d) => d.attendeeIds.includes(removeId)).length);
    add(
      'user_email_aliases.user_id',
      'Sign-in aliases',
      [...store.aliases.values()].filter((id) => id === removeId).length,
    );
    if (profileMode !== 'none')
      add('user_profiles.user_id', profileMode === 'move' ? 'Profile' : 'Profile (merged)', 1);
  }

  const warnings: string[] = [];
  if (keep.status === 'SUSPENDED' && !keep.mergedIntoId) {
    warnings.push('The account you keep is suspended. The person cannot sign in until you reactivate it.');
  }
  if (keep.status === 'INVITED' && remove.status === 'ACTIVE') {
    warnings.push(
      'The account you keep has never signed in. It becomes active the first time the person signs in with either address.',
    );
  }
  if (remove.lastLoginAt && keep.lastLoginAt && remove.lastLoginAt > keep.lastLoginAt) {
    warnings.push(
      'The duplicate was used more recently than the account you keep. Check you are keeping the right one (use Swap if not).',
    );
  }
  if (cancel.size) {
    warnings.push(
      `${cancel.size} ${cancel.size === 1 ? 'booking is' : 'bookings are'} cancelled to resolve clashes; the seats are released. No cancellation email is sent.`,
    );
  }

  const aliasesOf = (id: string) =>
    [...store.aliases.entries()].filter(([, uid]) => uid === id).map(([email]) => email);
  const summary = (u: UserDTO): MergeAccountSummaryDTO => ({
    user: toMergeUser(u),
    bookingsTotal: bookings.filter((b) => b.candidateId === u.id || b.interviewerId === u.id).length,
    upcomingBookings: bookings.filter(
      (b) =>
        b.status === 'CONFIRMED' &&
        (slotOf(b)?.startUtc ?? '') > now &&
        (b.candidateId === u.id || b.interviewerId === u.id),
    ).length,
    hasProfile: store.profiles.has(u.id),
    aliases: aliasesOf(u.id),
    version: versionOf(u),
  });

  return {
    keep,
    remove,
    cancel: [...cancel],
    cancelWaitlist: cancelWaitlist.map((w) => w.id),
    closeSwitch: closeSwitch.map((s) => s.id),
    profileMode,
    preview: {
      keep: summary(keep),
      remove: summary(remove),
      canMerge: blockers.length === 0,
      blockers,
      conflicts,
      moves,
      profile: { keepHasProfile: !!keepProfile, removeHasProfile: !!removeProfile, fields },
      signInEmailsAfter: same
        ? [keep.email, ...aliasesOf(keepId)]
        : [keep.email, ...aliasesOf(keepId), remove.email, ...aliasesOf(removeId)],
      sessionsToRevoke: 0,
      warnings,
    },
  };
}

export function applyLocalMerge(store: LocalMergeStore, actor: UserDTO, payload: MergeAccountsPayload): MergeResultDTO {
  const keepId = String(payload?.keepId ?? '');
  const removeId = String(payload?.removeId ?? '');
  if (!keepId || !removeId) throw new LocalMergeError('VALIDATION_ERROR', 'Choose the two accounts.');
  if (!payload.keepVersion || !payload.removeVersion) {
    throw new LocalMergeError('VALIDATION_ERROR', 'Preview the merge first (the account versions are missing).');
  }
  const choices = parseProfileChoices(payload.profileChoices);
  if (!choices.ok) throw new LocalMergeError('VALIDATION_ERROR', choices.message);
  const plan = planLocalMerge(store, actor, keepId, removeId);
  if (!plan.preview.canMerge) throw new LocalMergeError('CONFLICT', plan.preview.blockers[0]!.message);
  if (normalizeEmail(payload.confirmEmail ?? '') !== normalizeEmail(plan.remove.email)) {
    throw new LocalMergeError('VALIDATION_ERROR', `Type ${plan.remove.email} exactly to confirm.`);
  }
  if (versionOf(plan.keep) !== payload.keepVersion || versionOf(plan.remove) !== payload.removeVersion) {
    throw new LocalMergeError(
      'CONFLICT',
      'One of the accounts changed since you previewed the merge. Review the updated preview and try again.',
      { preview: plan.preview },
    );
  }

  const now = new Date().toISOString();
  const { keep, remove } = plan;
  const reason = `Duplicate account merged into ${keep.email}`;
  for (const id of plan.cancel) {
    const b = store.bookings.get(id);
    if (b && b.status === 'CONFIRMED') store.closeBooking(b, reason);
  }
  for (const id of plan.cancelWaitlist) {
    const w = store.waitlists.get(id);
    if (w) store.waitlists.set(id, { ...w, status: 'CANCELLED', updatedAt: now, version: w.version + 1 });
  }
  const swap = (id: string | null) => (id === removeId ? keepId : id);
  for (const s of store.slots.values()) {
    if (!s.assignedInterviewerIds.includes(removeId)) continue;
    store.slots.set(s.id, {
      ...s,
      assignedInterviewerIds: [...new Set(s.assignedInterviewerIds.map((x) => swap(x)!))],
    });
  }
  for (const b of store.bookings.values()) {
    if (b.candidateId === removeId || b.interviewerId === removeId) {
      store.bookings.set(b.id, { ...b, candidateId: swap(b.candidateId)!, interviewerId: swap(b.interviewerId) });
    }
  }
  for (const e of store.evaluations.values()) {
    if (e.interviewerId === removeId || e.publishedBy === removeId) {
      store.evaluations.set(e.id, { ...e, interviewerId: swap(e.interviewerId)!, publishedBy: swap(e.publishedBy) });
    }
  }
  for (const w of store.waitlists.values()) {
    if (w.candidateId === removeId) store.waitlists.set(w.id, { ...w, candidateId: keepId });
  }
  for (const s of store.switchRequests.values()) {
    if (s.requesterId === removeId || s.reviewedBy === removeId) {
      store.switchRequests.set(s.id, { ...s, requesterId: swap(s.requesterId)!, reviewedBy: swap(s.reviewedBy) });
    }
  }
  for (const r of store.changeRequests.values()) {
    if (r.requestedBy === removeId || r.assignedTo === removeId) {
      store.changeRequests.set(r.id, { ...r, requestedBy: swap(r.requestedBy)!, assignedTo: swap(r.assignedTo) });
    }
  }
  for (const d of store.demos.values()) {
    if (d.presenterId === removeId || d.attendeeIds.includes(removeId)) {
      store.demos.set(d.id, {
        ...d,
        presenterId: swap(d.presenterId)!,
        attendeeIds: [...new Set(d.attendeeIds.map((x) => swap(x)!))],
      });
    }
  }
  const choiceMap =
    plan.profileMode === 'merge' ? resolveProfileChoices(plan.preview.profile.fields, choices.value) : null;
  const removeProfile = store.profiles.get(removeId);
  if (plan.profileMode === 'move' && removeProfile) {
    store.profiles.set(keepId, { ...removeProfile, userId: keepId, updatedAt: now });
  } else if (plan.profileMode === 'merge' && removeProfile && choiceMap) {
    const merged = { ...store.profiles.get(keepId)!, updatedAt: now };
    for (const f of PROFILE_MERGE_FIELDS) if (choiceMap[f] === 'remove') merged[f] = removeProfile[f];
    store.profiles.set(keepId, merged);
  }
  store.profiles.delete(removeId);
  for (const [email, uid] of store.aliases) if (uid === removeId) store.aliases.set(email, keepId);
  const sessionsRevoked = store.revokeSessions(removeId);
  store.dropChallenges(remove.email);
  store.users.set(removeId, {
    ...remove,
    email: tombstoneEmail(removeId),
    // Frees the duplicate's username; the primary takes it below when it has none (docs/USERNAMES.md).
    username: null,
    status: 'SUSPENDED',
    mergedIntoId: keepId,
    mergedAt: now,
    updatedAt: now,
  });
  store.aliases.set(normalizeEmail(remove.email), keepId);
  store.users.set(keepId, {
    ...keep,
    ...(keep.username
      ? {}
      : { username: remove.username ?? null, usernameChangeableAt: remove.usernameChangeableAt ?? null }),
    updatedAt: now,
  });

  const diff = {
    keep: { id: keepId, email: keep.email },
    remove: { id: removeId, email: remove.email, username: remove.username ?? null },
    moved: Object.fromEntries(plan.preview.moves.map((m) => [m.key, m.count])),
    cancelledBookingIds: plan.cancel,
    aliasesAdded: [remove.email],
    profile: { mode: plan.profileMode, choices: choiceMap },
  };
  const movedCount = plan.preview.moves.reduce((n, m) => n + m.count, 0);
  store.audit(actor, keepId, `Merged ${remove.email} into ${keep.email} (${movedCount} records moved)`, diff);
  store.audit(actor, removeId, `Merged this account (${remove.email}) into ${keep.email}`, diff);

  const kept = store.users.get(keepId)!;
  const signInEmails = [kept.email, ...[...store.aliases.entries()].filter(([, id]) => id === keepId).map(([e]) => e)];
  return {
    mergeId: `mrg_${removeId}`,
    keep: toMergeUser(kept),
    removedId: removeId,
    removedEmail: remove.email,
    moved: plan.preview.moves,
    conflictsResolved: plan.preview.conflicts.filter((c) => c.kind !== 'SELF_INTERVIEW').length,
    sessionsRevoked,
    signInEmails,
  };
}

/** The key aliases and sign-in codes are stored under (canonical email). */
export const aliasKey = (email: string) => normalizeEmail(email);
