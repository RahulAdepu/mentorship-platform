import {
  sqliteTable,
  text,
  integer,
  real,
  primaryKey,
  uniqueIndex,
  index,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

// The SQL migrations are the source of truth for indexes; the query indexes added in
// migrations/0007_query_indexes.sql are not repeated here (Drizzle only builds queries from this).

const now = () => new Date().toISOString();

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  fullName: text('full_name').notNull(),
  role: text('role', { enum: ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'] }).notNull(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  status: text('status', { enum: ['ACTIVE', 'SUSPENDED', 'INVITED'] })
    .notNull()
    .default('INVITED'),
  timezone: text('timezone').notNull().default('Asia/Kolkata'),
  /** Where timezone came from (migration 0009): 'default' | 'auto' | 'manual'. */
  timezoneSource: text('timezone_source', { enum: ['default', 'auto', 'manual'] })
    .notNull()
    .default('default'),
  lastLoginAt: text('last_login_at'),
  createdAt: text('created_at').notNull().$defaultFn(now),
  updatedAt: text('updated_at').notNull().$defaultFn(now),
  /** Set when this account was merged into another one (migration 0012, docs/ACCOUNT_MERGE.md). */
  mergedIntoId: text('merged_into_id').references((): AnySQLiteColumn => users.id),
  mergedAt: text('merged_at'),
  /**
   * The name other candidates see as @username (migration 0014, docs/USERNAMES.md). Unique regardless of
   * case through idx_users_username_nocase (a partial expression index, so it is not declared here).
   */
  username: text('username'),
  /** Last change (not the first choice): another change is allowed 30 days later. */
  usernameChangedAt: text('username_changed_at'),
});

export const sessions = sqliteTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    createdAt: text('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('idx_sessions_user').on(t.userId)],
);

export const authChallenges = sqliteTable(
  'auth_challenges',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    codeHash: text('code_hash').notNull(),
    expiresAt: text('expires_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    consumedAt: text('consumed_at'),
    createdAt: text('created_at').notNull().$defaultFn(now),
    /** What the code is for (migration 0011): a sign-in code never verifies an access request, and vice versa. */
    purpose: text('purpose', { enum: ['SIGN_IN', 'ACCESS_REQUEST'] })
      .notNull()
      .default('SIGN_IN'),
  },
  (t) => [index('idx_auth_challenges_email').on(t.email, t.consumedAt)],
);

export const interviewSlots = sqliteTable(
  'interview_slots',
  {
    id: text('id').primaryKey(),
    dateIst: text('date_ist').notNull(),
    startUtc: text('start_utc').notNull(),
    endUtc: text('end_utc').notNull(),
    durationMin: integer('duration_min').notNull(),
    bufferMin: integer('buffer_min').notNull().default(15),
    capacity: integer('capacity').notNull().default(1),
    bookedCount: integer('booked_count').notNull().default(0),
    slotType: text('slot_type', { enum: ['INTERVIEW', 'BREAK'] }).notNull(),
    label: text('label').notNull(),
    status: text('status', { enum: ['OPEN', 'FULL', 'BLOCKED', 'CANCELLED'] })
      .notNull()
      .default('OPEN'),
    bookingDeadlineUtc: text('booking_deadline_utc').notNull(),
    createdAt: text('created_at').notNull().$defaultFn(now),
    updatedAt: text('updated_at').notNull().$defaultFn(now),
  },
  (t) => [
    index('idx_slots_date').on(t.dateIst),
    index('idx_slots_status').on(t.status, t.dateIst),
    index('idx_slots_start').on(t.startUtc), // migration 0006: reminder window lookup
  ],
);

export const slotInterviewers = sqliteTable(
  'slot_interviewers',
  {
    slotId: text('slot_id')
      .notNull()
      .references(() => interviewSlots.id, { onDelete: 'cascade' }),
    interviewerId: text('interviewer_id')
      .notNull()
      .references(() => users.id),
  },
  (t) => [primaryKey({ columns: [t.slotId, t.interviewerId] })],
);

export const bookings = sqliteTable(
  'bookings',
  {
    id: text('id').primaryKey(),
    slotId: text('slot_id')
      .notNull()
      .references(() => interviewSlots.id),
    candidateId: text('candidate_id')
      .notNull()
      .references(() => users.id),
    interviewerId: text('interviewer_id').references(() => users.id),
    status: text('status', { enum: ['CONFIRMED', 'CANCELLED', 'RESCHEDULED', 'COMPLETED', 'NO_SHOW'] })
      .notNull()
      .default('CONFIRMED'),
    attendance: text('attendance', { enum: ['PENDING', 'PRESENT', 'LATE', 'NO_SHOW', 'EXCUSED'] })
      .notNull()
      .default('PENDING'),
    topicNote: text('topic_note').notNull().default(''),
    cancelReason: text('cancel_reason').notNull().default(''),
    calendarEventId: text('calendar_event_id'),
    calendarSyncStatus: text('calendar_sync_status').notNull().default('NOT_STARTED'),
    rescheduledFromId: text('rescheduled_from_id').references((): AnySQLiteColumn => bookings.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: text('created_at').notNull().$defaultFn(now),
    updatedAt: text('updated_at').notNull().$defaultFn(now),
  },
  (t) => [
    uniqueIndex('idx_bookings_slot_candidate_status').on(t.slotId, t.candidateId, t.status),
    index('idx_bookings_candidate').on(t.candidateId, t.status),
    index('idx_bookings_slot').on(t.slotId, t.status),
    uniqueIndex('idx_bookings_idempotency').on(t.idempotencyKey),
  ],
);

export const evaluations = sqliteTable(
  'evaluations',
  {
    id: text('id').primaryKey(),
    bookingId: text('booking_id')
      .notNull()
      .references(() => bookings.id),
    interviewerId: text('interviewer_id')
      .notNull()
      .references(() => users.id),
    criteriaScores: text('criteria_scores').notNull().default('[]'),
    overallScore: real('overall_score').notNull().default(0),
    outcome: text('outcome', { enum: ['STRONG_YES', 'YES', 'MAYBE', 'NO', 'NEEDS_FOLLOWUP'] }).notNull(),
    privateNotes: text('private_notes').notNull().default(''),
    candidateFeedback: text('candidate_feedback').notNull().default(''),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(false),
    publishedAt: text('published_at'),
    publishedBy: text('published_by').references(() => users.id),
    createdAt: text('created_at').notNull().$defaultFn(now),
    updatedAt: text('updated_at').notNull().$defaultFn(now),
  },
  (t) => [uniqueIndex('idx_evaluations_booking_interviewer').on(t.bookingId, t.interviewerId)],
);

export const waitlists = sqliteTable(
  'waitlists',
  {
    id: text('id').primaryKey(),
    candidateId: text('candidate_id')
      .notNull()
      .references(() => users.id),
    targetDateIst: text('target_date_ist').notNull(),
    preferredSlotId: text('preferred_slot_id').references(() => interviewSlots.id),
    status: text('status', { enum: ['WAITING', 'OFFERED', 'CONVERTED', 'EXPIRED', 'CANCELLED'] })
      .notNull()
      .default('WAITING'),
    position: integer('position').notNull(),
    offerExpiresAt: text('offer_expires_at'),
    createdAt: text('created_at').notNull().$defaultFn(now),
    updatedAt: text('updated_at').notNull().$defaultFn(now),
  },
  (t) => [index('idx_waitlists_date').on(t.targetDateIst, t.status)],
);

export const slotSwitchRequests = sqliteTable('slot_switch_requests', {
  id: text('id').primaryKey(),
  requesterBookingId: text('requester_booking_id')
    .notNull()
    .references(() => bookings.id),
  requesterId: text('requester_id')
    .notNull()
    .references(() => users.id),
  targetSlotId: text('target_slot_id').references(() => interviewSlots.id),
  counterpartyBookingId: text('counterparty_booking_id').references(() => bookings.id),
  reason: text('reason').notNull().default(''),
  status: text('status').notNull().default('PENDING'),
  reviewedBy: text('reviewed_by').references(() => users.id),
  reviewNote: text('review_note').notNull().default(''),
  createdAt: text('created_at').notNull().$defaultFn(now),
  updatedAt: text('updated_at').notNull().$defaultFn(now),
});

export const changeRequests = sqliteTable('change_requests', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  category: text('category').notNull().default(''),
  priority: text('priority', { enum: ['P0', 'P1', 'P2', 'P3'] })
    .notNull()
    .default('P2'),
  status: text('status').notNull().default('PROPOSED'),
  requestedBy: text('requested_by')
    .notNull()
    .references(() => users.id),
  assignedTo: text('assigned_to').references(() => users.id),
  devNotes: text('dev_notes').notNull().default(''),
  qaNotes: text('qa_notes').notNull().default(''),
  createdAt: text('created_at').notNull().$defaultFn(now),
  updatedAt: text('updated_at').notNull().$defaultFn(now),
});

export const technicalDemos = sqliteTable('technical_demos', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  presenterId: text('presenter_id')
    .notNull()
    .references(() => users.id),
  startUtc: text('start_utc').notNull(),
  endUtc: text('end_utc').notNull(),
  meetingLink: text('meeting_link').notNull().default(''),
  attendeeIds: text('attendee_ids').notNull().default('[]'),
  status: text('status', { enum: ['SCHEDULED', 'COMPLETED', 'CANCELLED'] })
    .notNull()
    .default('SCHEDULED'),
  summaryNotes: text('summary_notes').notNull().default(''),
  calendarEventId: text('calendar_event_id'),
  calendarSyncStatus: text('calendar_sync_status').notNull().default('NOT_STARTED'),
  createdAt: text('created_at').notNull().$defaultFn(now),
  updatedAt: text('updated_at').notNull().$defaultFn(now),
});

export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    eventKey: text('event_key').notNull().unique(),
    channel: text('channel', { enum: ['EMAIL', 'CALENDAR'] }).notNull(),
    recipientEmail: text('recipient_email').notNull(),
    template: text('template').notNull(),
    payload: text('payload').notNull().default('{}'),
    status: text('status', { enum: ['PENDING', 'SENT', 'FAILED', 'DEAD_LETTER'] })
      .notNull()
      .default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error').notNull().default(''),
    nextRetryAt: text('next_retry_at'),
    sentAt: text('sent_at'),
    createdAt: text('created_at').notNull().$defaultFn(now),
    updatedAt: text('updated_at').notNull().$defaultFn(now),
  },
  (t) => [index('idx_notifications_status').on(t.status, t.nextRetryAt)],
);

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    timestampUtc: text('timestamp_utc').notNull().$defaultFn(now),
    actorId: text('actor_id').notNull(),
    actorRole: text('actor_role').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    summary: text('summary').notNull().default(''),
    diffSanitized: text('diff_sanitized').notNull().default('{}'),
    /** CRITICAL | HIGH | MEDIUM, from the action (shared/audit-severity.ts; migration 0010). */
    severity: text('severity', { enum: ['CRITICAL', 'HIGH', 'MEDIUM'] })
      .notNull()
      .default('HIGH'),
  },
  (t) => [
    index('idx_audit_action').on(t.action, t.timestampUtc),
    index('idx_audit_entity').on(t.entityType, t.entityId),
    index('idx_audit_severity').on(t.severity, t.timestampUtc),
    index('idx_audit_actor').on(t.actorId, t.timestampUtc),
  ],
);

export const systemSettings = sqliteTable('system_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: text('updated_at').notNull().$defaultFn(now),
});

/** Self-service profile (migration 0005). List columns hold JSON arrays validated by shared/profile.ts. */
export const userProfiles = sqliteTable('user_profiles', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  headline: text('headline').notNull().default(''),
  bio: text('bio').notNull().default(''),
  location: text('location').notNull().default(''),
  phone: text('phone'),
  linkedinUrl: text('linkedin_url'),
  githubUrl: text('github_url'),
  portfolioUrl: text('portfolio_url'),
  yearsExperience: integer('years_experience'),
  skills: text('skills').notNull().default('[]'),
  experience: text('experience').notNull().default('[]'),
  education: text('education').notNull().default('[]'),
  createdAt: text('created_at').notNull().$defaultFn(now),
  updatedAt: text('updated_at').notNull().$defaultFn(now),
});

/** Access requests from people not on the platform (migration 0011, docs/ACCESS_REQUESTS.md). */
export const accessRequests = sqliteTable(
  'access_requests',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    fullName: text('full_name').notNull(),
    message: text('message').notNull().default(''),
    source: text('source', { enum: ['GOOGLE', 'EMAIL_CODE'] }).notNull(),
    status: text('status', { enum: ['PENDING', 'APPROVED', 'DENIED', 'WITHDRAWN', 'EXPIRED'] })
      .notNull()
      .default('PENDING'),
    requestedRole: text('requested_role', { enum: ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'] })
      .notNull()
      .default('CANDIDATE'),
    grantedRole: text('granted_role', { enum: ['FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE'] }),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    decidedBy: text('decided_by').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: text('decided_at'),
    decisionNote: text('decision_note').notNull().default(''),
    noteShared: integer('note_shared', { mode: 'boolean' }).notNull().default(false),
    decisionId: text('decision_id'),
    submitCount: integer('submit_count').notNull().default(1),
    ipHash: text('ip_hash').notNull().default(''),
    createdAt: text('created_at').notNull().$defaultFn(now),
    updatedAt: text('updated_at').notNull().$defaultFn(now),
  },
  (t) => [
    index('idx_access_requests_status').on(t.status, t.createdAt),
    index('idx_access_requests_email').on(t.email, t.createdAt),
  ],
);

/** Durable anti-abuse counters for access requests (key_hash is an HMAC, never a raw email or IP). */
export const accessRequestAttempts = sqliteTable(
  'access_request_attempts',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    keyHash: text('key_hash').notNull(),
    createdAt: text('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('idx_access_request_attempts').on(t.kind, t.keyHash, t.createdAt)],
);

/** Extra sign-in addresses: the old email of an account merged into this one (migration 0012). */
export const userEmailAliases = sqliteTable(
  'user_email_aliases',
  {
    email: text('email').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    sourceUserId: text('source_user_id').references(() => users.id),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('idx_email_aliases_user').on(t.userId)],
);

/** One row per account merge; its insert is the merge's concurrency guard (migration 0012). */
export const accountMerges = sqliteTable('account_merges', {
  id: text('id').primaryKey(),
  keepId: text('keep_id')
    .notNull()
    .references(() => users.id),
  removeId: text('remove_id')
    .notNull()
    .references(() => users.id),
  actorId: text('actor_id').notNull(),
  removedEmail: text('removed_email').notNull(),
  summary: text('summary').notNull().default('{}'),
  createdAt: text('created_at').notNull().$defaultFn(now),
});
