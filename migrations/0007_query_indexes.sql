-- Indexes for the WHERE / JOIN / ORDER BY columns of the list endpoints, the cron and the
-- booking write paths (measured in docs/PERFORMANCE.md; plans checked with EXPLAIN QUERY PLAN on
-- a seeded local D1). Only CREATE INDEX IF NOT EXISTS: no table rebuilds, safe on populated
-- databases and safe to re-run.
--
-- Note: D1 enforces foreign keys on every query by default, so the Worker no longer sends
-- 'PRAGMA foreign_keys = ON' per request (the comment in 0001 predates that).

-- GET /api/users/audit: newest 200 entries without sorting the whole log.
CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp_utc);

-- GET /api/notifications: newest 200 without sorting the whole queue.
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);
-- Queue delivery (cron every 5 min, 'Deliver now'): due EMAIL rows only. idx_notifications_status
-- also visited every PENDING CALENDAR row, which wait for a calendar integration and only grow.
CREATE INDEX IF NOT EXISTS idx_notifications_due ON notifications(channel, status, next_retry_at);

-- GET /api/users: newest 500 accounts without sorting the table.
CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at);

-- GET /api/bookings (admin, keyset pages by created_at, id).
CREATE INDEX IF NOT EXISTS idx_bookings_created ON bookings(created_at, id);

-- GET /api/evaluations (admin: created_at order; interviewer: own scorecards).
CREATE INDEX IF NOT EXISTS idx_evaluations_created ON evaluations(created_at, id);
CREATE INDEX IF NOT EXISTS idx_evaluations_interviewer ON evaluations(interviewer_id, created_at);

-- GET /api/admin/waitlists order (date newest first, then queue position).
CREATE INDEX IF NOT EXISTS idx_waitlists_admin_order ON waitlists(target_date_ist DESC, position, id);
-- GET /api/bookings/waitlist (candidate's own entries); slot regeneration checks preferred slots.
CREATE INDEX IF NOT EXISTS idx_waitlists_candidate ON waitlists(candidate_id, created_at);
CREATE INDEX IF NOT EXISTS idx_waitlists_preferred_slot ON waitlists(preferred_slot_id)
  WHERE preferred_slot_id IS NOT NULL;

-- Switch requests: candidate's own list, admin list order, the pending check / auto-cancel on a
-- booking (requester_booking_id), and slot regeneration (target_slot_id).
CREATE INDEX IF NOT EXISTS idx_switch_requester ON slot_switch_requests(requester_id, created_at);
CREATE INDEX IF NOT EXISTS idx_switch_created ON slot_switch_requests(created_at, id);
CREATE INDEX IF NOT EXISTS idx_switch_booking ON slot_switch_requests(requester_booking_id, status);
CREATE INDEX IF NOT EXISTS idx_switch_target_slot ON slot_switch_requests(target_slot_id)
  WHERE target_slot_id IS NOT NULL;

-- GET /api/ops/demos (start_utc order) and GET /api/ops/change-requests (created_at order).
CREATE INDEX IF NOT EXISTS idx_demos_start ON technical_demos(start_utc, id);
CREATE INDEX IF NOT EXISTS idx_change_requests_created ON change_requests(created_at);
