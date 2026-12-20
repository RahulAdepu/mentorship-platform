-- 1) UNIQUE(slot_id, candidate_id, status) blocked a second CANCELLED/RESCHEDULED row for the
--    same candidate+slot. Only one CONFIRMED booking per candidate+slot should be unique.
--    SQLite can't drop a table constraint, so the table is rebuilt (D1-recommended procedure).
-- 2) Enforce maxActiveBookingsPerCandidate on insert so concurrent requests can't exceed it.
-- NOTE: Apply before importing data. Verified on the local D1 engine: on an empty or fresh
--       database it applies cleanly; if evaluations already reference bookings, D1 rejects the
--       rebuild and rolls the whole file back (no data loss), and this needs a manual plan.
PRAGMA defer_foreign_keys = true;

CREATE TABLE bookings_new (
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
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO bookings_new (id, slot_id, candidate_id, interviewer_id, status, attendance, topic_note,
  cancel_reason, calendar_event_id, calendar_sync_status, rescheduled_from_id, idempotency_key,
  created_at, updated_at)
SELECT id, slot_id, candidate_id, interviewer_id, status, attendance, topic_note,
  cancel_reason, calendar_event_id, calendar_sync_status, rescheduled_from_id, idempotency_key,
  created_at, updated_at
FROM bookings;

DROP TABLE bookings;
ALTER TABLE bookings_new RENAME TO bookings;

CREATE INDEX idx_bookings_candidate ON bookings(candidate_id, status);
CREATE INDEX idx_bookings_slot ON bookings(slot_id, status);
CREATE INDEX idx_bookings_interviewer ON bookings(interviewer_id) WHERE interviewer_id IS NOT NULL;
CREATE UNIQUE INDEX idx_bookings_idempotency ON bookings(idempotency_key);
CREATE UNIQUE INDEX idx_bookings_one_confirmed_per_slot
  ON bookings(slot_id, candidate_id) WHERE status = 'CONFIRMED';

CREATE TRIGGER trg_bookings_active_limit
BEFORE INSERT ON bookings
WHEN NEW.status = 'CONFIRMED'
  AND (
    SELECT COUNT(*) FROM bookings b
    JOIN interview_slots s ON s.id = b.slot_id
    WHERE b.candidate_id = NEW.candidate_id
      AND b.status = 'CONFIRMED'
      AND s.end_utc > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  ) >= COALESCE(
    (SELECT CAST(value AS INTEGER) FROM system_settings WHERE key = 'maxActiveBookingsPerCandidate'),
    1
  )
BEGIN
  SELECT RAISE(ABORT, 'DUPLICATE_BOOKING');
END;
