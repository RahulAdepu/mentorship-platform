-- Slot counters are maintained by the database, not by the API.
--
-- Previously each route read the booking, checked status = 'CONFIRMED', then ran a batch that
-- updated the booking and decremented interview_slots.booked_count unconditionally. Two
-- concurrent cancels (or a cancel racing a reschedule / switch approval) both passed the check
-- and decremented twice, so a full slot reopened and accepted an extra booking.
--
-- Now:
--   * booked_count changes only as a side effect of a booking row changing, so it always equals
--     the number of seat-holding bookings (every status except CANCELLED / RESCHEDULED; completed
--     and no-show interviews keep their seat, exactly as before).
--   * Closing a booking (-> CANCELLED / RESCHEDULED) that is not CONFIRMED aborts with
--     BOOKING_NOT_CONFIRMED, which rolls back the whole batch (e.g. the new booking of a
--     reschedule that lost the race). The API maps it to 409.
--   * Over-capacity is still rejected by trg_slot_capacity_update (0002) with SLOT_FULL.
--
-- Data imports: insert interview_slots with booked_count = 0 (or any value; it is recomputed
-- below only when this migration runs) and let these triggers count the imported bookings.
--
-- Also: at most one live INTERVIEW slot per Saturday start time, so concurrent "generate"
-- requests cannot insert duplicate slots. Breaks are excluded because overlapping default
-- breaks can legitimately share a start time.
--
-- No table rebuilds: safe on databases whose rows are referenced by foreign keys.

CREATE TRIGGER IF NOT EXISTS trg_bookings_close_requires_confirmed
BEFORE UPDATE OF status ON bookings
WHEN NEW.status IN ('CANCELLED', 'RESCHEDULED') AND OLD.status <> 'CONFIRMED'
BEGIN
  SELECT RAISE(ABORT, 'BOOKING_NOT_CONFIRMED');
END;

CREATE TRIGGER IF NOT EXISTS trg_bookings_count_insert
AFTER INSERT ON bookings
WHEN NEW.status NOT IN ('CANCELLED', 'RESCHEDULED')
BEGIN
  UPDATE interview_slots
  SET booked_count = booked_count + 1,
      status = CASE WHEN status = 'OPEN' AND booked_count + 1 >= capacity THEN 'FULL' ELSE status END,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = NEW.slot_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_bookings_count_release
AFTER UPDATE OF status, slot_id ON bookings
WHEN OLD.status NOT IN ('CANCELLED', 'RESCHEDULED')
  AND (NEW.status IN ('CANCELLED', 'RESCHEDULED') OR NEW.slot_id <> OLD.slot_id)
BEGIN
  UPDATE interview_slots
  SET booked_count = booked_count - 1,
      status = CASE WHEN status = 'FULL' THEN 'OPEN' ELSE status END,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = OLD.slot_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_bookings_count_take
AFTER UPDATE OF status, slot_id ON bookings
WHEN NEW.status NOT IN ('CANCELLED', 'RESCHEDULED')
  AND (OLD.status IN ('CANCELLED', 'RESCHEDULED') OR NEW.slot_id <> OLD.slot_id)
BEGIN
  UPDATE interview_slots
  SET booked_count = booked_count + 1,
      status = CASE WHEN status = 'OPEN' AND booked_count + 1 >= capacity THEN 'FULL' ELSE status END,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = NEW.slot_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_bookings_count_delete
AFTER DELETE ON bookings
WHEN OLD.status NOT IN ('CANCELLED', 'RESCHEDULED')
BEGIN
  UPDATE interview_slots
  SET booked_count = booked_count - 1,
      status = CASE WHEN status = 'FULL' THEN 'OPEN' ELSE status END,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = OLD.slot_id;
END;

-- Bring any existing counters in line with the bookings (no-op on an empty database).
UPDATE interview_slots
SET booked_count = (
  SELECT COUNT(*) FROM bookings b
  WHERE b.slot_id = interview_slots.id AND b.status NOT IN ('CANCELLED', 'RESCHEDULED')
)
WHERE booked_count <> (
  SELECT COUNT(*) FROM bookings b
  WHERE b.slot_id = interview_slots.id AND b.status NOT IN ('CANCELLED', 'RESCHEDULED')
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_slots_one_live_interview_per_start
  ON interview_slots(date_ist, start_utc)
  WHERE status <> 'CANCELLED' AND slot_type = 'INTERVIEW';
