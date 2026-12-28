# Schedule Settings

How admins (Founder, Co-Founder) set up Saturdays on **Admin → Schedule and slots**, what the page checks, and
why it works this way. Code: `src/features/booking/ScheduleManagerPage.tsx`, `src/lib/scheduling.ts`
(`validateBreakDraft`), `src/lib/datetime.ts` (`formatHourOfDay`, `formatIstMinutesRange`).

## Seats per slot

- **Every slot seats one candidate.** Interviews are one-to-one, so there is no capacity setting and no **+** /
  **−** buttons; the timeline shows "1 seat".
- The API accepts only `1` for `capacity` (`PATCH /api/slots/:id`) and `defaultCapacityPerSlot`
  (`PATCH /api/settings`). Anything else is `VALIDATION_ERROR`: "Each slot seats one candidate."
- Migration `0013_one_seat_per_slot.sql` shrinks every upcoming interview slot with more than one seat to the seats
  already taken (at least one), so no free extra seat is left; a booked one becomes Full (a Blocked slot stays
  Blocked). It also sets the stored default to 1. Past slots and breaks are not touched.
- **Slots that already hold two or more bookings keep them all**, so nobody is removed. The timeline shows them as
  "2 seats · 2 booked". These slots cannot be swapped ([Slot swaps](SLOT_SWAPS.md#rules-and-edge-cases)). When one of the bookings is cancelled or moved, the slot gives up that seat and stays
  Full (trigger `trg_slot_legacy_seats_shrink` in 0013), so nobody new can join. To list them:
  `SELECT id, date_ist, label, capacity, booked_count FROM interview_slots WHERE capacity > 1;`
  (the result also includes past slots, which keep their history).
- Generating a Saturday always creates one-seat slots, even if an old backup restored a larger stored default.

## What candidates see

Candidates see a slot's state, not a seat count:

| Badge         | Meaning                                                |
| ------------- | ------------------------------------------------------ |
| **Available** | Open and bookable                                      |
| **Full**      | Every seat is taken                                    |
| **Closed**    | Past the booking deadline                              |
| BLOCKED       | Blocked by an admin (shown with an Unavailable button) |

Admins still see seats: "1 seat · 0 booked" in the timeline, "(1 seat left)" in **Book for a candidate**.

A candidate's own slot shows **Your slot**, and a booked slot names its holder; see [Slot swaps](SLOT_SWAPS.md).

## Default Saturday template

**Start time (IST)** and **End time (IST)** are dropdowns of whole hours (start 0–22, end 1–24; stored as
hour numbers). End must be after start: the error shows under End time and nothing is saved.

### 12h / 24h toggle

The **12h | 24h** switch in the card's top-right corner changes how template times are written:

| 12h              | 24h             |
| ---------------- | --------------- |
| 9 AM             | 09:00           |
| 12 PM            | 12:00           |
| 12 AM (midnight) | 24:00 (end)     |
| 11–11:15 AM IST  | 11:00–11:15 IST |

It only changes labels (hour dropdowns and the break list), never the stored values. The choice is kept per
browser in `localStorage` (`miop_schedule_hour_cycle_v1`); 12h is the default. The break time inputs use the
browser's own time picker.

## Panel break windows

Breaks are blocked out of every generated Saturday (no slot overlaps them).

- **Add:** fill Break label, Start (IST), End (IST) and press **Add break** (or Enter).
- **Edit:** press the pencil on a row (`Edit <label>`). The row turns into label, start and end fields with
  **Save break** / **Cancel**. Enter saves the row, Escape cancels. One row is edited at a time; opening
  another discards the first.
- **Remove:** the trash button.

Adding, editing and removing change the page's draft only. **An "Unsaved changes" note appears next to Save
default template until you press it**; reloading the page discards the draft.

### Rules (same for add and edit)

| Rule                                             | Message                                               |
| ------------------------------------------------ | ----------------------------------------------------- |
| Label required (spaces trimmed, runs collapsed)  | Enter a break label.                                  |
| Label at most 40 characters                      | Keep the break label to 40 characters or fewer.       |
| Both times present                               | Enter a start and end time.                           |
| End after start                                  | The break must end after it starts.                   |
| Inside the day window (start time … end time)    | The break must fall within the day (9 AM – 8 PM IST). |
| No overlap with another break (touching is fine) | Overlaps Lunch Break (1–2 PM IST).                    |
| At most 12 breaks (add only)                     | You can have at most 12 breaks.                       |

Errors appear next to the row (or under the add form). The list always stays sorted by start time. If you
narrow the day so an existing break falls outside it, saving is refused with a message naming the break.

The API (`api/src/routes/settings.ts`) independently checks ids, labels (≤ 60 characters), 0–1440 minute
bounds, end after start, at most 12 breaks and end hour after start hour; the stricter UI rules keep admins
from saving templates that would generate odd days.

## Decisions

- **Exactly one seat.** Every interview is one candidate with one panel.
- **"Available" instead of "N left".** A seat count invites candidates to read it as scarcity (or confusion
  when it says "2 left" for a one-person interview); they only need to know whether they can book.
- **Breaks edit the draft, not the server.** Matches the rest of the template form: one Save, one audit entry,
  and nothing half-applied.
- **Hour dropdowns instead of number fields.** Only whole hours are valid, and a dropdown can show 12h or 24h
  labels without changing the stored integer.

## Editing a slot's time

Any slot or break nobody has booked has an **Edit time** button in the timeline. See
[SLOT_EDITING.md](SLOT_EDITING.md) for the rules, API and race handling.
