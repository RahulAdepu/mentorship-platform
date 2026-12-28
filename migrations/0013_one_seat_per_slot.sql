-- One seat per slot: interviews are one-to-one (docs/SCHEDULE_SETTINGS.md).
-- Every upcoming interview slot with more than one seat keeps only the seats already taken (at
-- least one), so no slot is left with a free extra seat. A slot that holds a booking becomes FULL
-- in the same write; BLOCKED / CANCELLED slots keep their status. Past slots are left as they are.
-- capacity never drops below booked_count, so the 0002 capacity guard is never tripped.
UPDATE interview_slots
SET capacity = MAX(1, booked_count),
    status = CASE WHEN status IN ('OPEN', 'FULL') AND booked_count >= 1 THEN 'FULL' ELSE status END
WHERE slot_type = 'INTERVIEW' AND capacity > 1 AND start_utc > strftime('%Y-%m-%dT%H:%M:%fZ','now');

UPDATE system_settings SET value = '1' WHERE key = 'defaultCapacityPerSlot';

-- A legacy slot that still holds several bookings gives up each seat as it is released, so it never
-- reopens for a newcomer. Only on a decrease: a restore recounts such a slot upwards from 0.
-- Status is set here too, so the result does not depend on what the release trigger wrote.
CREATE TRIGGER IF NOT EXISTS trg_slot_legacy_seats_shrink
AFTER UPDATE OF booked_count ON interview_slots
WHEN NEW.slot_type = 'INTERVIEW' AND NEW.capacity > 1 AND NEW.booked_count < OLD.booked_count
BEGIN
  UPDATE interview_slots
  SET capacity = MAX(1, booked_count),
      status = CASE
        WHEN status NOT IN ('OPEN', 'FULL') THEN status
        WHEN booked_count >= 1 THEN 'FULL'
        ELSE 'OPEN'
      END
  WHERE id = NEW.id;
END;
