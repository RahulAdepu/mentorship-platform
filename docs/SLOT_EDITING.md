# Editing a slot's time

Admins (Founder, Co-Founder) can change the time of any interview slot or panel break **that nobody has
booked** on **Admin → Schedule and slots → Saturday slot timeline**. Code: `shared/slot-edit.ts` (rules),
`api/src/routes/slots.ts` (`editSlotTime`), `src/features/booking/SlotTimeEditor.tsx` (form),
`ScheduleManagerPage.tsx` (button), and the demo backend `localCoreAdapter.updateSlot`.

## Using it

1. Press **Edit time** on a slot (or a break) row. Booked slots have no button; their "n/m booked" text
   carries the hint "Booked slots can't be moved". Slots that already started have no button either.
2. Enter **Start (IST)** and **Length**. Slots are defined in IST, so the form works in IST. The preview shows
   the new range in IST (written 12h or 24h following the page's 12h/24h toggle) and, when the viewer's
   display zone is not India, the same range in that zone.
3. **Save time** (Enter) or **Cancel** (Escape). Errors show under the fields in plain words; the list
   refreshes after a save.

## API

`PATCH /api/slots/:id` (permission `slots.manage`), body sent on its own (not with status/capacity/label):

```json
{ "startMinuteIst": 810, "durationMin": 45 }
```

- `startMinuteIst`: minutes after midnight IST on the slot's own day (810 = 1:30 PM). Omit to keep the start.
- `durationMin`: new length in minutes. Omit to keep the length.
- Chosen over an ISO timestamp so no one has to parse time zones: the server builds the UTC instants from
  the slot's `dateIst`. Returns the updated `SlotDTO`.

## Rules (server is the authority)

| Rule                                                                                                                 | Failure                                                                    |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Any booking on the slot: "Someone has booked this slot, so its time can't change. Cancel or move the booking first." | 409 CONFLICT                                                               |
| Slot already started, or the new start is in the past                                                                | 409 / 400                                                                  |
| Start on a 5-minute mark, 0:00-23:55; the slot must end by midnight IST (same Saturday)                              | 400 VALIDATION_ERROR                                                       |
| Length a multiple of 5. **Interview slots: 45 or 60 only. Breaks: 15-180.**                                          | 400 VALIDATION_ERROR                                                       |
| Overlap with another live (non-cancelled) slot or break that day. Touching ends are fine                             | 409, names the clash in IST, e.g. "That time overlaps Early (2-3 AM IST)." |
| Same start as another live slot (DB unique index)                                                                    | 409                                                                        |
| Not a Founder/Co-Founder                                                                                             | 403                                                                        |

Why interviews are limited to 45/60: `interview_slots.duration_min` has `CHECK (duration_min IN (45, 60))`
(migration 0001) and SQLite cannot relax a CHECK without rebuilding the table, which we avoid. A break's
`duration_min` column is the template's slot length, not its own length, so editing a break changes only
`start_utc`/`end_utc`.

## Race safety

The route reads the slot, validates, then writes with one guarded statement:
`UPDATE interview_slots SET ... WHERE id = ? AND booked_count = 0 AND status != 'CANCELLED'`.
`booked_count` is kept by triggers (migration 0004), so a booking that lands between the read and the write
makes the update change 0 rows, and the route answers the same "Someone has booked this slot" CONFLICT.

## What changes

`start_utc`, `end_utc`, `duration_min` (interviews), and `booking_deadline_utc` (new start minus
`settings.bookingDeadlineHours`, as in `/generate`; a break's deadline is its start). The label, capacity,
status and `date_ist` stay. Audit: action `slots.update`, summary "Moved Slot 3 to 1:30-2:15 PM IST", diff
`{ from, to }` with UTC instants, IST start minute and text.

## Tests

`api/src/routes/slot-edit.test.ts` (route, including the race), `tests/unit/slot-edit.test.tsx` (shared
rules and the form), `tests/integration/contract.test.ts` (demo backend).
