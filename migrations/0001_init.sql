-- Migration 0001: Initial schema
-- All tables use TEXT UUIDs, ISO-8601 timestamps, and CHECK constraints for enums.
-- PRAGMA foreign_keys = ON is set per-connection in the Worker.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('FOUNDER','CO_FOUNDER','INTERVIEWER','CANDIDATE')),
  email_verified INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'INVITED' CHECK (status IN ('ACTIVE','SUSPENDED','INVITED')),
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE auth_challenges (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_auth_challenges_email ON auth_challenges(email, consumed_at);

CREATE TABLE interview_slots (
  id TEXT PRIMARY KEY,
  date_ist TEXT NOT NULL,
  start_utc TEXT NOT NULL,
  end_utc TEXT NOT NULL,
  duration_min INTEGER NOT NULL CHECK (duration_min IN (45, 60)),
  buffer_min INTEGER NOT NULL DEFAULT 15,
  capacity INTEGER NOT NULL DEFAULT 2,
  booked_count INTEGER NOT NULL DEFAULT 0,
  slot_type TEXT NOT NULL CHECK (slot_type IN ('INTERVIEW','BREAK')),
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','FULL','BLOCKED','CANCELLED')),
  booking_deadline_utc TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_slots_date ON interview_slots(date_ist);
CREATE INDEX idx_slots_status ON interview_slots(status, date_ist);

CREATE TABLE slot_interviewers (
  slot_id TEXT NOT NULL REFERENCES interview_slots(id) ON DELETE CASCADE,
  interviewer_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (slot_id, interviewer_id)
);

CREATE TABLE bookings (
  id TEXT PRIMARY KEY,
  slot_id TEXT NOT NULL REFERENCES interview_slots(id),
  candidate_id TEXT NOT NULL REFERENCES users(id),
  interviewer_id TEXT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'CONFIRMED'
    CHECK (status IN ('CONFIRMED','CANCELLED','RESCHEDULED','COMPLETED','NO_SHOW')),
  attendance TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (attendance IN ('PENDING','PRESENT','LATE','NO_SHOW','EXCUSED')),
  topic_note TEXT NOT NULL DEFAULT '',
  cancel_reason TEXT NOT NULL DEFAULT '',
  calendar_event_id TEXT,
  calendar_sync_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
  rescheduled_from_id TEXT REFERENCES bookings(id),
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(slot_id, candidate_id, status)
);
CREATE INDEX idx_bookings_candidate ON bookings(candidate_id, status);
CREATE INDEX idx_bookings_slot ON bookings(slot_id, status);
CREATE INDEX idx_bookings_interviewer ON bookings(interviewer_id) WHERE interviewer_id IS NOT NULL;
CREATE UNIQUE INDEX idx_bookings_idempotency ON bookings(idempotency_key);

CREATE TABLE evaluations (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  interviewer_id TEXT NOT NULL REFERENCES users(id),
  criteria_scores TEXT NOT NULL DEFAULT '[]',
  overall_score REAL NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL CHECK (outcome IN ('STRONG_YES','YES','MAYBE','NO','NEEDS_FOLLOWUP')),
  private_notes TEXT NOT NULL DEFAULT '',
  candidate_feedback TEXT NOT NULL DEFAULT '',
  is_published INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  published_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(booking_id, interviewer_id)
);

CREATE TABLE waitlists (
  id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL REFERENCES users(id),
  target_date_ist TEXT NOT NULL,
  preferred_slot_id TEXT REFERENCES interview_slots(id),
  status TEXT NOT NULL DEFAULT 'WAITING'
    CHECK (status IN ('WAITING','OFFERED','CONVERTED','EXPIRED','CANCELLED')),
  position INTEGER NOT NULL,
  offer_expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_waitlists_date ON waitlists(target_date_ist, status);

CREATE TABLE slot_switch_requests (
  id TEXT PRIMARY KEY,
  requester_booking_id TEXT NOT NULL REFERENCES bookings(id),
  requester_id TEXT NOT NULL REFERENCES users(id),
  target_slot_id TEXT REFERENCES interview_slots(id),
  counterparty_booking_id TEXT REFERENCES bookings(id),
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING',
  reviewed_by TEXT REFERENCES users(id),
  review_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE change_requests (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'P2' CHECK (priority IN ('P0','P1','P2','P3')),
  status TEXT NOT NULL DEFAULT 'PROPOSED',
  requested_by TEXT NOT NULL REFERENCES users(id),
  assigned_to TEXT REFERENCES users(id),
  dev_notes TEXT NOT NULL DEFAULT '',
  qa_notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE technical_demos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  presenter_id TEXT NOT NULL REFERENCES users(id),
  start_utc TEXT NOT NULL,
  end_utc TEXT NOT NULL,
  meeting_link TEXT NOT NULL DEFAULT '',
  attendee_ids TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','COMPLETED','CANCELLED')),
  summary_notes TEXT NOT NULL DEFAULT '',
  calendar_event_id TEXT,
  calendar_sync_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL CHECK (channel IN ('EMAIL','CALENDAR')),
  recipient_email TEXT NOT NULL,
  template TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED','DEAD_LETTER')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  next_retry_at TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_notifications_status ON notifications(status, next_retry_at);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  timestamp_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  diff_sanitized TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_audit_action ON audit_logs(action, timestamp_utc);
CREATE INDEX idx_audit_entity ON audit_logs(entity_type, entity_id);

CREATE TABLE system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
