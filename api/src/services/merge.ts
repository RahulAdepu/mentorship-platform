// Account merge (docs/ACCOUNT_MERGE.md): one person, two accounts. The admin keeps one (the primary)
// and removes the other (the duplicate); everything the duplicate owns moves to the primary in ONE
// atomic D1 batch, and the duplicate is retired (never deleted). Plan first (pure reads, also the
// preview), then run the plan.
import { sql, inArray, type SQL } from 'drizzle-orm';
import { SQLiteAsyncDialect } from 'drizzle-orm/sqlite-core';
import type { ActorInfo } from '../env';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';
import { auditStatement } from '../db/audit';
import { generateId } from '../lib/crypto';
import { toUserDTO } from '../lib/user-dto';
import { loadSettings } from './settings';
import { closeOpenRequestsStmts } from './switch-requests';
import {
  MERGE_BLOCKER_TEXT,
  PROFILE_FIELD_COLUMNS,
  PROFILE_MERGE_FIELDS,
  profileFieldDiffs,
  rangesOverlap,
  resolveProfileChoices,
  roleMismatchMessage,
  tombstoneEmail,
  type MergeAccountSummaryDTO,
  type MergeBlockerDTO,
  type MergeConflictDTO,
  type MergeMoveDTO,
  type MergePreviewDTO,
  type MergeUserDTO,
  type ProfileChoices,
  type ProfileMergeField,
} from '../../../shared/merge';
import type { Role } from '../../../shared/types';

type UserRow = typeof schema.users.$inferSelect;
type ProfileRow = typeof schema.userProfiles.$inferSelect;

const ROLE_LABEL: Record<Role, string> = {
  FOUNDER: 'Founder',
  CO_FOUNDER: 'Co-Founder',
  INTERVIEWER: 'Interviewer',
  CANDIDATE: 'Candidate',
};

/**
 * How the merge treats every column that references users(id). The introspection test
 * (merge-fk-coverage.test.ts) fails when a migration adds a users foreign key that is not listed
 * here, so a new table can never silently keep data on a merged-away account.
 *
 *   repoint          UPDATE t SET col = keep WHERE col = remove
 *   repoint-dedupe   same, but rows that would duplicate a primary-key pair are dropped (slot_interviewers)
 *   profile          user_profiles: moved, or merged field by field when both accounts have one
 *   sessions         the duplicate's sessions are revoked and stay on it (history)
 *   history          deliberately left pointing at the duplicate (merge records, aliases' origin)
 *
 * `optional` tables may not exist yet on every database (they come from other migrations).
 */
export const USER_FK_RULES: Record<
  string,
  {
    handling: 'repoint' | 'repoint-dedupe' | 'profile' | 'sessions' | 'history';
    label: string;
    idColumn?: string;
    optional?: boolean;
  }
> = {
  'sessions.user_id': { handling: 'sessions', label: 'Sessions' },
  'slot_interviewers.interviewer_id': { handling: 'repoint-dedupe', label: 'Slot assignments', idColumn: 'slot_id' },
  'bookings.candidate_id': { handling: 'repoint', label: 'Bookings (as candidate)', idColumn: 'id' },
  'bookings.interviewer_id': { handling: 'repoint', label: 'Bookings (as interviewer)', idColumn: 'id' },
  'evaluations.interviewer_id': { handling: 'repoint', label: 'Scorecards written', idColumn: 'id' },
  'evaluations.published_by': { handling: 'repoint', label: 'Scorecards published', idColumn: 'id' },
  'waitlists.candidate_id': { handling: 'repoint', label: 'Waitlist entries', idColumn: 'id' },
  'slot_switch_requests.requester_id': { handling: 'repoint', label: 'Slot switch requests', idColumn: 'id' },
  'slot_switch_requests.reviewed_by': { handling: 'repoint', label: 'Switch requests reviewed', idColumn: 'id' },
  'change_requests.requested_by': { handling: 'repoint', label: 'Change requests raised', idColumn: 'id' },
  'change_requests.assigned_to': { handling: 'repoint', label: 'Change requests assigned', idColumn: 'id' },
  'technical_demos.presenter_id': { handling: 'repoint', label: 'Demos presented', idColumn: 'id' },
  'user_profiles.user_id': { handling: 'profile', label: 'Profile' },
  'user_email_aliases.user_id': { handling: 'repoint', label: 'Sign-in aliases', idColumn: 'email' },
  'user_email_aliases.source_user_id': { handling: 'history', label: 'Alias origin' },
  'account_merges.keep_id': { handling: 'history', label: 'Merge records' },
  'account_merges.remove_id': { handling: 'history', label: 'Merge records' },
  'users.merged_into_id': { handling: 'history', label: 'Earlier merges' },
  // Access requests (migration 0011): the account a request created, and who approved or denied it.
  'access_requests.user_id': { handling: 'repoint', label: 'Access requests', idColumn: 'id', optional: true },
  'access_requests.decided_by': {
    handling: 'repoint',
    label: 'Access requests decided',
    idColumn: 'id',
    optional: true,
  },
};

const IDENT = /^[a-z_]+$/;
const splitKey = (key: string) => {
  const [table, column] = key.split('.') as [string, string];
  if (!IDENT.test(table) || !IDENT.test(column)) throw new Error(`Bad merge rule key ${key}`);
  return { table, column };
};

/** Statuses of a switch request that is still open. */
const OPEN_SWITCH = ['PENDING', 'COUNTERPARTY_ACCEPTED'];
const ACTIVE_WAITLIST = ['WAITING', 'OFFERED'];

interface BookingRow {
  id: string;
  slot_id: string;
  candidate_id: string;
  interviewer_id: string | null;
  status: string;
  start_utc: string;
  end_utc: string;
}

export interface MergePlan {
  preview: MergePreviewDTO;
  keep: UserRow;
  remove: UserRow;
  cancelBookingIds: string[];
  cancelWaitlistIds: string[];
  closeSwitchRequestIds: string[];
  profileMode: 'none' | 'move' | 'merge';
  /** Moved row ids per table.column, for the audit trail and manual recovery. */
  movedIds: Record<string, string[]>;
  existingTables: Set<string>;
  demoAttendance: number;
}

export function toMergeUserDTO(u: UserRow): MergeUserDTO {
  return { ...toUserDTO(u), mergedIntoId: u.mergedIntoId ?? null, mergedAt: u.mergedAt ?? null };
}

export class MergeNotFound extends Error {}

/** Reads everything the merge needs and decides what will happen. No writes. */
export async function planMerge(db: DrizzleDb, actor: ActorInfo, keepId: string, removeId: string): Promise<MergePlan> {
  const users = await db
    .select()
    .from(schema.users)
    .where(inArray(schema.users.id, [keepId, removeId]))
    .all();
  const keep = users.find((u) => u.id === keepId);
  const remove = users.find((u) => u.id === removeId);
  if (!keep || !remove) throw new MergeNotFound('Account not found.');

  const nowIso = new Date().toISOString();
  const same = keepId === removeId;
  const tables = await db.all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table'`);
  const existingTables = new Set(tables.map((t) => t.name));

  const [bookings, aliases, profiles, sameBookingEvals, waitlists, switchRequests, sessionCount, settings, dupSlots] =
    await Promise.all([
      db.all<BookingRow>(sql`
        SELECT b.id, b.slot_id, b.candidate_id, b.interviewer_id, b.status, s.start_utc, s.end_utc
        FROM bookings b JOIN interview_slots s ON s.id = b.slot_id
        WHERE b.candidate_id IN (${keepId}, ${removeId}) OR b.interviewer_id IN (${keepId}, ${removeId})
        ORDER BY s.start_utc, b.id`),
      db
        .select()
        .from(schema.userEmailAliases)
        .where(inArray(schema.userEmailAliases.userId, [keepId, removeId]))
        .orderBy(schema.userEmailAliases.createdAt)
        .all(),
      db
        .select()
        .from(schema.userProfiles)
        .where(inArray(schema.userProfiles.userId, [keepId, removeId]))
        .all(),
      db.all<{ booking_id: string }>(sql`
        SELECT e1.booking_id FROM evaluations e1
        JOIN evaluations e2 ON e2.booking_id = e1.booking_id AND e2.interviewer_id = ${keepId}
        WHERE e1.interviewer_id = ${removeId}`),
      db.all<{ id: string; candidate_id: string; target_date_ist: string; status: string }>(sql`
        SELECT id, candidate_id, target_date_ist, status FROM waitlists
        WHERE candidate_id IN (${keepId}, ${removeId}) AND status IN ('WAITING', 'OFFERED')
        ORDER BY created_at, id`),
      db.all<{ id: string; requester_booking_id: string; counterparty_booking_id: string | null; status: string }>(sql`
        SELECT id, requester_booking_id, counterparty_booking_id, status FROM slot_switch_requests
        WHERE status IN ('PENDING', 'COUNTERPARTY_ACCEPTED')`),
      db.get<{ n: number }>(
        sql`SELECT COUNT(*) AS n FROM sessions WHERE user_id = ${removeId} AND revoked_at IS NULL AND expires_at > ${nowIso}`,
      ),
      loadSettings(db),
      db.all<{ slot_id: string }>(sql`
        SELECT a.slot_id FROM slot_interviewers a
        JOIN slot_interviewers b ON b.slot_id = a.slot_id AND b.interviewer_id = ${keepId}
        WHERE a.interviewer_id = ${removeId}`),
    ]);

  // ── Blockers ──────────────────────────────────────────────────────────────
  const blockers: MergeBlockerDTO[] = [];
  if (same) blockers.push({ code: 'SAME_ACCOUNT', message: MERGE_BLOCKER_TEXT.SAME_ACCOUNT });
  if (remove.role === 'FOUNDER') blockers.push({ code: 'FOUNDER', message: MERGE_BLOCKER_TEXT.FOUNDER });
  if (remove.id === actor.id)
    blockers.push({ code: 'ACTOR_IS_DUPLICATE', message: MERGE_BLOCKER_TEXT.ACTOR_IS_DUPLICATE });
  if (keep.mergedIntoId || remove.mergedIntoId) {
    blockers.push({ code: 'ALREADY_MERGED', message: MERGE_BLOCKER_TEXT.ALREADY_MERGED });
  }
  if (!same && keep.role !== remove.role) {
    blockers.push({ code: 'ROLE_MISMATCH', message: roleMismatchMessage(keep.role, remove.role, ROLE_LABEL) });
  }
  if (sameBookingEvals.length) {
    blockers.push({
      code: 'EVALUATION_SAME_BOOKING',
      message: `Both accounts wrote a scorecard for the same interview (${sameBookingEvals.length}). Delete or reassign one of them first; scorecards are never merged automatically.`,
    });
  }

  // ── Conflicts resolved by rule ───────────────────────────────────────────
  const conflicts: MergeConflictDTO[] = [];
  const cancel = new Set<string>();
  const when = (b: BookingRow) => `${b.start_utc.slice(0, 16).replace('T', ' ')} UTC`;
  const keepConfirmed = bookings.filter((b) => b.candidate_id === keepId && b.status === 'CONFIRMED');
  const removeConfirmed = bookings.filter((b) => b.candidate_id === removeId && b.status === 'CONFIRMED');
  if (!same) {
    for (const r of removeConfirmed) {
      const sameSlot = keepConfirmed.find((k) => k.slot_id === r.slot_id);
      if (sameSlot) {
        cancel.add(r.id);
        conflicts.push({
          kind: 'BOOKING_SAME_SLOT',
          message: `Both accounts hold a confirmed booking in the same slot (${when(r)}).`,
          resolution: "The duplicate's booking is cancelled; the kept account's booking stays.",
          entityId: r.id,
        });
        continue;
      }
      if (r.end_utc > nowIso) {
        const clash = keepConfirmed.find(
          (k) => k.end_utc > nowIso && rangesOverlap(k.start_utc, k.end_utc, r.start_utc, r.end_utc),
        );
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
    const limit = Math.max(1, Number(settings.maxActiveBookingsPerCandidate) || 1);
    const keepActive = keepConfirmed.filter((b) => b.end_utc > nowIso).length;
    const movingActive = removeConfirmed.filter((b) => !cancel.has(b.id) && b.end_utc > nowIso);
    let room = Math.max(0, limit - keepActive);
    for (const b of movingActive) {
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
      const pair = new Set([b.candidate_id, b.interviewer_id]);
      if (b.interviewer_id && pair.has(keepId) && pair.has(removeId)) {
        conflicts.push({
          kind: 'SELF_INTERVIEW',
          message: `A booking (${when(b)}) has one account as candidate and the other as interviewer; after the merge the person would interview themselves.`,
          resolution: 'Kept as it is. Assign another interviewer from Bookings.',
          entityId: b.id,
        });
      }
    }
  }

  const closeSwitch = switchRequests.filter(
    (s) =>
      OPEN_SWITCH.includes(s.status) &&
      (cancel.has(s.requester_booking_id) || (!!s.counterparty_booking_id && cancel.has(s.counterparty_booking_id))),
  );
  for (const s of closeSwitch) {
    conflicts.push({
      kind: 'SWITCH_REQUEST_CLOSED',
      message: 'An open slot switch request involves a booking that the merge cancels.',
      resolution: cancel.has(s.requester_booking_id) ? 'The switch request is cancelled.' : 'The swap request expires.',
      entityId: s.id,
    });
  }

  const cancelWaitlist: string[] = [];
  if (!same) {
    const keepDates = new Set(
      waitlists
        .filter((w) => w.candidate_id === keepId && ACTIVE_WAITLIST.includes(w.status))
        .map((w) => w.target_date_ist),
    );
    for (const w of waitlists.filter((x) => x.candidate_id === removeId && ACTIVE_WAITLIST.includes(x.status))) {
      if (!keepDates.has(w.target_date_ist)) continue;
      cancelWaitlist.push(w.id);
      conflicts.push({
        kind: 'WAITLIST_SAME_DATE',
        message: `Both accounts are on the waitlist for ${w.target_date_ist}.`,
        resolution: "The duplicate's waitlist entry is cancelled; the kept account keeps its place.",
        entityId: w.id,
      });
    }
  }

  if (dupSlots.length) {
    conflicts.push({
      kind: 'SLOT_ASSIGNMENT_DUPLICATE',
      message: `Both accounts are assigned to the same ${dupSlots.length === 1 ? 'slot' : `${dupSlots.length} slots`}.`,
      resolution: "The duplicate's assignment is dropped (the kept account stays assigned).",
    });
  }

  // ── Profile ──────────────────────────────────────────────────────────────
  const keepProfile = profiles.find((p) => p.userId === keepId);
  const removeProfile = profiles.find((p) => p.userId === removeId);
  const profileMode: MergePlan['profileMode'] = !removeProfile || same ? 'none' : keepProfile ? 'merge' : 'move';
  const fields =
    profileMode === 'merge' ? profileFieldDiffs(profileValues(keepProfile!), profileValues(removeProfile!)) : [];
  if (profileMode === 'merge') {
    conflicts.push({
      kind: 'PROFILE_BOTH',
      message: 'Both accounts have a profile.',
      resolution:
        "The kept account's values are used; empty ones are filled from the duplicate. You can choose per field.",
    });
  }

  // ── What moves ───────────────────────────────────────────────────────────
  const movedIds: Record<string, string[]> = {};
  const moves: MergeMoveDTO[] = [];
  if (!same) {
    const rules = Object.entries(USER_FK_RULES).filter(
      ([key, r]) =>
        (r.handling === 'repoint' || r.handling === 'repoint-dedupe') && existingTables.has(splitKey(key).table),
    );
    const idLists = await Promise.all(
      rules.map(([key, r]) => {
        const { table, column } = splitKey(key);
        return db.all<{ id: string }>(
          sql`SELECT ${sql.raw(r.idColumn ?? 'rowid')} AS id FROM ${sql.raw(table)} WHERE ${sql.raw(column)} = ${removeId}`,
        );
      }),
    );
    rules.forEach(([key, r], i) => {
      const ids = idLists[i]!.map((x) => String(x.id));
      if (!ids.length) return;
      movedIds[key] = ids;
      moves.push({ key, label: r.label, count: ids.length });
    });
  }
  const demoAttendance = same
    ? 0
    : ((
        await db.get<{ n: number }>(
          sql`SELECT COUNT(*) AS n FROM technical_demos WHERE EXISTS (SELECT 1 FROM json_each(attendee_ids) WHERE value = ${removeId})`,
        )
      )?.n ?? 0);
  if (demoAttendance)
    moves.push({ key: 'technical_demos.attendee_ids', label: 'Demos attended', count: demoAttendance });
  if (profileMode !== 'none')
    moves.push({
      key: 'user_profiles.user_id',
      label: profileMode === 'move' ? 'Profile' : 'Profile (merged)',
      count: 1,
    });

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

  const keepAliases = aliases.filter((a) => a.userId === keepId).map((a) => a.email);
  const removeAliases = aliases.filter((a) => a.userId === removeId).map((a) => a.email);
  const summary = (u: UserRow, own: string[]): MergeAccountSummaryDTO => ({
    user: toMergeUserDTO(u),
    bookingsTotal: bookings.filter((b) => b.candidate_id === u.id || b.interviewer_id === u.id).length,
    upcomingBookings: bookings.filter(
      (b) => b.status === 'CONFIRMED' && b.start_utc > nowIso && (b.candidate_id === u.id || b.interviewer_id === u.id),
    ).length,
    hasProfile: profiles.some((p) => p.userId === u.id),
    aliases: own,
    version: u.updatedAt,
  });

  return {
    keep,
    remove,
    cancelBookingIds: [...cancel],
    cancelWaitlistIds: cancelWaitlist,
    closeSwitchRequestIds: closeSwitch.map((s) => s.id),
    profileMode,
    movedIds,
    existingTables,
    demoAttendance,
    preview: {
      keep: summary(keep, keepAliases),
      remove: summary(remove, removeAliases),
      canMerge: blockers.length === 0,
      blockers,
      conflicts,
      moves,
      profile: { keepHasProfile: !!keepProfile, removeHasProfile: !!removeProfile, fields },
      signInEmailsAfter: same
        ? [keep.email, ...keepAliases]
        : [keep.email, ...keepAliases, remove.email, ...removeAliases],
      sessionsToRevoke: sessionCount?.n ?? 0,
      warnings,
    },
  };
}

function profileValues(p: ProfileRow): Record<ProfileMergeField, unknown> {
  return {
    headline: p.headline,
    bio: p.bio,
    location: p.location,
    phone: p.phone,
    linkedinUrl: p.linkedinUrl,
    githubUrl: p.githubUrl,
    portfolioUrl: p.portfolioUrl,
    yearsExperience: p.yearsExperience,
    skills: p.skills,
    experience: p.experience,
    education: p.education,
  };
}

export class MergeStale extends Error {}

const dialect = new SQLiteAsyncDialect();

/**
 * Runs a plan in ONE D1 batch. The first statement inserts the account_merges row only if both
 * accounts still have the versions the admin previewed and neither is merged; otherwise it violates
 * NOT NULL and the whole batch rolls back (MergeStale). Booking rows are changed by status so the
 * slot-counter triggers keep booked_count right; booked_count is never written here.
 */
export async function executeMerge(
  db: DrizzleDb,
  d1: D1Database,
  actor: ActorInfo,
  plan: MergePlan,
  input: { keepVersion: string; removeVersion: string; profileChoices: ProfileChoices },
): Promise<{ mergeId: string; sessionsRevoked: number; choices: Record<ProfileMergeField, 'keep' | 'remove'> | null }> {
  const { keep, remove } = plan;
  const keepId = keep.id;
  const removeId = remove.id;
  const now = new Date().toISOString();
  const mergeId = generateId('mrg');
  const tomb = tombstoneEmail(removeId);
  const choices =
    plan.profileMode === 'merge' ? resolveProfileChoices(plan.preview.profile.fields, input.profileChoices) : null;
  const reason = `Duplicate account merged into ${keep.email}`;

  const record = {
    keep: { id: keepId, email: keep.email, role: keep.role, status: keep.status },
    remove: {
      id: removeId,
      email: remove.email,
      role: remove.role,
      status: remove.status,
      fullName: remove.fullName,
      username: remove.username ?? null,
    },
    tombstone: tomb,
    moved: Object.fromEntries(plan.preview.moves.map((m) => [m.key, m.count])),
    movedIds: plan.movedIds,
    cancelledBookingIds: plan.cancelBookingIds,
    cancelledWaitlistIds: plan.cancelWaitlistIds,
    closedSwitchRequestIds: plan.closeSwitchRequestIds,
    conflicts: plan.preview.conflicts.map((c) => ({ kind: c.kind, entityId: c.entityId ?? null })),
    profile: { mode: plan.profileMode, choices },
    aliasesAdded: [remove.email],
    aliasesMoved: plan.preview.remove.aliases,
    sessionsRevoked: plan.preview.sessionsToRevoke,
  };

  const jsonIds = (ids: string[]) => JSON.stringify(ids);
  // Raw D1 statements in one d1.batch (D1 runs a batch as a single transaction).
  const prepared = (query: { sql: string; params: unknown[] }) => d1.prepare(query.sql).bind(...query.params);
  const q = (query: SQL) => prepared(dialect.sqlToQuery(query));
  const stmts: D1PreparedStatement[] = [];

  // 1. Guard + merge record.
  stmts.push(
    q(sql`
      INSERT INTO account_merges (id, keep_id, remove_id, actor_id, removed_email, summary, created_at)
      VALUES (${mergeId}, ${keepId},
        CASE WHEN
          (SELECT updated_at FROM users WHERE id = ${keepId} AND merged_into_id IS NULL) = ${input.keepVersion}
          AND (SELECT updated_at FROM users WHERE id = ${removeId} AND merged_into_id IS NULL AND role <> 'FOUNDER') = ${input.removeVersion}
          AND (SELECT role FROM users WHERE id = ${keepId}) = (SELECT role FROM users WHERE id = ${removeId})
        THEN ${removeId} ELSE NULL END,
        ${actor.id}, ${remove.email}, ${JSON.stringify(record)}, ${now})`),
  );

  // 2. Conflicts: cancel the duplicate's clashing bookings (triggers release the seats), close switch
  //    requests on them, cancel duplicate waitlist entries.
  if (plan.cancelBookingIds.length) {
    stmts.push(
      q(sql`
        UPDATE bookings SET status = 'CANCELLED', cancel_reason = ${reason}, updated_at = ${now}
        WHERE id IN (SELECT value FROM json_each(${jsonIds(plan.cancelBookingIds)})) AND status = 'CONFIRMED'`),
    );
  }
  // Same rule as every other booking close: its own requests are CANCELLED, swaps asked of it EXPIRE.
  for (const bookingId of plan.cancelBookingIds) {
    for (const stmt of closeOpenRequestsStmts(db, bookingId, now)) stmts.push(prepared(stmt.toSQL()));
  }
  if (plan.cancelWaitlistIds.length) {
    stmts.push(
      q(sql`
        UPDATE waitlists SET status = 'CANCELLED', updated_at = ${now}
        WHERE id IN (SELECT value FROM json_each(${jsonIds(plan.cancelWaitlistIds)})) AND status IN ('WAITING', 'OFFERED')`),
    );
  }

  // 3. Slot assignments: move, dropping pairs the kept account already has.
  stmts.push(
    q(sql`UPDATE OR IGNORE slot_interviewers SET interviewer_id = ${keepId} WHERE interviewer_id = ${removeId}`),
  );
  stmts.push(q(sql`DELETE FROM slot_interviewers WHERE interviewer_id = ${removeId}`));

  // 4. Profile.
  if (plan.profileMode === 'move') {
    stmts.push(q(sql`UPDATE user_profiles SET user_id = ${keepId}, updated_at = ${now} WHERE user_id = ${removeId}`));
  } else if (plan.profileMode === 'merge' && choices) {
    const taken = PROFILE_MERGE_FIELDS.filter((f) => choices[f] === 'remove');
    if (taken.length) {
      const sets = sql.join(
        taken.map((f) => {
          const col = sql.raw(PROFILE_FIELD_COLUMNS[f]);
          return sql`${col} = (SELECT ${col} FROM user_profiles WHERE user_id = ${removeId})`;
        }),
        sql`, `,
      );
      stmts.push(q(sql`UPDATE user_profiles SET ${sets}, updated_at = ${now} WHERE user_id = ${keepId}`));
    }
    stmts.push(q(sql`DELETE FROM user_profiles WHERE user_id = ${removeId}`));
  }

  // 5. Every other users foreign key.
  for (const [key, rule] of Object.entries(USER_FK_RULES)) {
    if (rule.handling !== 'repoint') continue;
    const { table, column } = splitKey(key);
    if (!plan.existingTables.has(table)) continue;
    stmts.push(
      q(sql`UPDATE ${sql.raw(table)} SET ${sql.raw(column)} = ${keepId} WHERE ${sql.raw(column)} = ${removeId}`),
    );
  }
  // Demo attendee lists are JSON arrays of user ids (no foreign key).
  stmts.push(
    q(sql`
      UPDATE technical_demos
      SET attendee_ids = (
        SELECT json_group_array(v) FROM (
          SELECT DISTINCT CASE WHEN value = ${removeId} THEN ${keepId} ELSE value END AS v FROM json_each(technical_demos.attendee_ids)
        )
      )
      WHERE EXISTS (SELECT 1 FROM json_each(attendee_ids) WHERE value = ${removeId})`),
  );

  // 6. Sign-in: revoke the duplicate's sessions (the kept account's stay), drop its pending codes.
  const sessionsAt = stmts.length;
  stmts.push(q(sql`UPDATE sessions SET revoked_at = ${now} WHERE user_id = ${removeId} AND revoked_at IS NULL`));
  stmts.push(q(sql`DELETE FROM auth_challenges WHERE email = ${remove.email}`));

  // 7. Retire the duplicate, then keep its old address as a sign-in alias of the primary. The duplicate's
  //    username is cleared first, so the primary can take it below without tripping the unique index.
  stmts.push(
    q(sql`
      UPDATE users SET status = 'SUSPENDED', email = ${tomb}, username = NULL, merged_into_id = ${keepId}, merged_at = ${now}, updated_at = ${now}
      WHERE id = ${removeId}`),
  );
  stmts.push(
    q(sql`
      INSERT INTO user_email_aliases (email, user_id, source_user_id, created_by, created_at)
      VALUES (${remove.email}, ${keepId}, ${removeId}, ${actor.id}, ${now})`),
  );
  // The primary keeps its username; with none, it takes the duplicate's (and its 30-day clock).
  stmts.push(
    q(sql`
      UPDATE users SET
        username = COALESCE(username, ${remove.username ?? null}),
        username_changed_at = CASE WHEN username IS NULL THEN ${remove.usernameChangedAt ?? null} ELSE username_changed_at END,
        updated_at = ${now}
      WHERE id = ${keepId}`),
  );

  // 8. Audit on both accounts' history.
  const moved = plan.preview.moves.reduce((n, m) => n + m.count, 0);
  const auditDiff = {
    mergeId,
    ...record,
    before: { keep: record.keep, remove: record.remove },
    after: {
      keep: { id: keepId, email: keep.email, signInEmails: plan.preview.signInEmailsAfter },
      remove: { id: removeId, email: tomb, status: 'SUSPENDED', mergedIntoId: keepId },
    },
  };
  stmts.push(
    prepared(
      auditStatement(
        db,
        actor,
        'users.merge',
        'user',
        keepId,
        `Merged ${remove.email} into ${keep.email} (${moved} records moved)`,
        auditDiff,
      ).toSQL(),
    ),
  );
  stmts.push(
    prepared(
      auditStatement(
        db,
        actor,
        'users.merge',
        'user',
        removeId,
        `Merged this account (${remove.email}) into ${keep.email}`,
        auditDiff,
      ).toSQL(),
    ),
  );

  let results: D1Result[];
  try {
    results = await d1.batch(stmts);
  } catch (err) {
    const msg = `${(err as Error).message} ${String((err as { cause?: unknown }).cause ?? '')}`;
    if (
      /NOT NULL constraint failed: account_merges\.remove_id|UNIQUE constraint failed|EMAIL_IS_ALIAS|BOOKING_NOT_CONFIRMED|SLOT_FULL/.test(
        msg,
      )
    ) {
      throw new MergeStale(msg);
    }
    throw err;
  }
  return { mergeId, sessionsRevoked: results[sessionsAt]?.meta?.changes ?? plan.preview.sessionsToRevoke, choices };
}
