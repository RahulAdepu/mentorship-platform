-- Enforce slot capacity in the database so concurrent bookings can never overfill a slot.
-- A batch that trips this aborts and rolls back entirely; the API maps 'SLOT_FULL' to HTTP 409.
CREATE TRIGGER IF NOT EXISTS trg_slot_capacity_insert
BEFORE INSERT ON interview_slots
WHEN NEW.booked_count < 0 OR NEW.booked_count > NEW.capacity
BEGIN
  SELECT RAISE(ABORT, 'SLOT_FULL');
END;

CREATE TRIGGER IF NOT EXISTS trg_slot_capacity_update
BEFORE UPDATE OF booked_count, capacity ON interview_slots
WHEN NEW.booked_count < 0 OR NEW.booked_count > NEW.capacity
BEGIN
  SELECT RAISE(ABORT, 'SLOT_FULL');
END;
