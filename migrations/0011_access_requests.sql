-- Migration 0011: access requests (docs/ACCESS_REQUESTS.md).
--
-- Someone who is not on the platform (registration mode INVITE_ONLY) can ask for access after proving
-- they control the email address (Google with email_verified, or a one-time code). Founders and
-- co-founders approve (an INVITED account is created) or deny (optional note, 30-day cooldown).
--
-- access_requests: one row per request. At most one PENDING row per email (partial UNIQUE index);
-- resubmitting while pending updates that row. Decided rows stay for the cooldown and the history,
-- then the daily retention job deletes them (180 days); PENDING rows older than 30 days are EXPIRED.
--   user_id      the account an approval created (SET NULL if that invite is later revoked)
--   decision_id  random token of the decision that won, so the audit/notification inserts in the same
--                D1 batch only fire for the admin whose conditional UPDATE changed the row
--   note_shared  1 when the admin chose to include decision_note in the email to the requester
--   ip_hash      HMAC of the client address (never the raw IP)
--
-- access_request_attempts: durable per-email / per-IP counters for the anti-abuse limits (code sends
-- and submissions). key_hash is an HMAC, never the raw email or IP. Rows older than 2 days are deleted
-- by the daily retention job.
--
-- auth_challenges.purpose: a code issued to request access ('ACCESS_REQUEST') can never sign anyone
-- in, and a sign-in code ('SIGN_IN') can never verify an access request. ADD COLUMN only (no rebuild);
-- existing rows become 'SIGN_IN'. Not idempotent (no ADD COLUMN IF NOT EXISTS); wrangler records
-- applied migrations in d1_migrations so it runs once per database.

CREATE TABLE IF NOT EXISTS access_requests (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  full_name TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL CHECK (source IN ('GOOGLE', 'EMAIL_CODE')),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'DENIED', 'WITHDRAWN', 'EXPIRED')),
  requested_role TEXT NOT NULL DEFAULT 'CANDIDATE'
    CHECK (requested_role IN ('FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE')),
  granted_role TEXT CHECK (granted_role IS NULL OR granted_role IN ('FOUNDER', 'CO_FOUNDER', 'INTERVIEWER', 'CANDIDATE')),
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT,
  decision_note TEXT NOT NULL DEFAULT '',
  note_shared INTEGER NOT NULL DEFAULT 0 CHECK (note_shared IN (0, 1)),
  decision_id TEXT,
  submit_count INTEGER NOT NULL DEFAULT 1,
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One PENDING request per email (case-insensitive: the column is COLLATE NOCASE).
CREATE UNIQUE INDEX IF NOT EXISTS uq_access_requests_pending_email ON access_requests(email) WHERE status = 'PENDING';
-- Admin list (filter by status, newest first), the pending count and the retention scans.
CREATE INDEX IF NOT EXISTS idx_access_requests_status ON access_requests(status, created_at);
-- Requester status / cooldown lookups by email.
CREATE INDEX IF NOT EXISTS idx_access_requests_email ON access_requests(email, created_at);

CREATE TABLE IF NOT EXISTS access_request_attempts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_access_request_attempts ON access_request_attempts(kind, key_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_access_request_attempts_created ON access_request_attempts(created_at);

ALTER TABLE auth_challenges ADD COLUMN purpose TEXT NOT NULL DEFAULT 'SIGN_IN'
  CHECK (purpose IN ('SIGN_IN', 'ACCESS_REQUEST'));
