-- The cron trigger looks up interviews starting in the next reminder window (booking reminders,
-- api/src/services/reminders.ts) every 5 minutes; index start_utc so that is a range seek.
CREATE INDEX IF NOT EXISTS idx_slots_start ON interview_slots(start_utc);
