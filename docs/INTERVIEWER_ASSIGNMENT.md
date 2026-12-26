# Interviewer assignment

Who can be assigned to interview a candidate, and the "one interview at a time" rule. Terms follow
[GLOSSARY.md](GLOSSARY.md).

## Defaults

- **One seat per slot, one interview per interviewer.** New slots get one seat
  (`defaultCapacityPerSlot: 1`, see [SCHEDULE_SETTINGS.md](SCHEDULE_SETTINGS.md)). An interviewer can hold
  only one confirmed interview at any moment.
- **Founders are not interviewers.** Only accounts with the **Interviewer** role (`INTERVIEWER`) can be
  assigned. Founders and co-founders run the platform; they appear in the interviewer list only when
  **Settings → Who can interview → Founders can interview** is on.

## Rules

| Rule                         | Detail                                                                                                                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who can be assigned          | `ACTIVE` users with role `INTERVIEWER`. With `foundersCanInterview: true`, also `FOUNDER` and `CO_FOUNDER`, labelled "(Founder)" / "(Co-founder)" in the picker. Candidates never. Suspended or invited users never. |
| One interview at a time      | An interviewer cannot be assigned to a booking whose slot overlaps another of their `CONFIRMED` bookings. Ranges overlap when each starts before the other ends; back-to-back slots do not overlap.                  |
| Slots with more than 1 seat  | Each seat is its own booking, and the seats of one slot overlap each other, so a 2-seat slot needs **two different interviewers**.                                                                                   |
| Existing founder assignments | Bookings assigned to a founder before this rule (or while the setting was on) keep working: they show the founder's name everywhere, and the founder still sees them. Re-saving the same person is a no-op.          |
| Reassigning                  | Moving a booking to someone else always follows the rule. Moving it back to a founder while the setting is off is refused.                                                                                           |
| Unassigning                  | "Not assigned" is always allowed.                                                                                                                                                                                    |

Only `CONFIRMED` bookings occupy an interviewer's time; cancelled, rescheduled, completed and no-show bookings
do not.

## The setting

| Key                    | Type    | Default | Where                                                           |
| ---------------------- | ------- | ------- | --------------------------------------------------------------- |
| `foundersCanInterview` | boolean | `false` | Settings page, card "Who can interview" (switch with help text) |

`PATCH /api/settings { "foundersCanInterview": true }` (founders and co-founders; `settings.manage`). Any other
value than `true` / `false` is a `400 VALIDATION_ERROR`. Changes are audited as `settings.update`.

Turning it **off** does not unassign anyone: founder assignments stay until an admin changes them. On the
Bookings page such a booking shows "<Name> (Founder) · not an interviewer" as the current value, with a tooltip
explaining it, so it is easy to spot and reassign.

## Where the rule lives

| Place                                                           | What it does                                                                                                     |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `shared/interviewers.ts`                                        | `canInterview(role, foundersCanInterview)`, `rangesOverlap`, picker labels and both error messages (one source). |
| `api/src/routes/admin.ts` `POST /api/admin/bookings/:id/assign` | Enforces the role rule and the overlap check on the server (the authority).                                      |
| `src/services/adapters/localDevAdapter.ts`                      | Same rules in the local demo mode.                                                                               |
| `src/features/admin/interviewerOptions.ts`                      | Builds the Bookings page picker: eligible people only, busy people disabled with a reason.                       |
| `src/app/navigation.ts`                                         | Founders get a **My Interviews** nav item only while the setting is on.                                          |

## What admins see

- **Bookings → Interviewer picker** lists only people who can interview. Someone who already has an
  overlapping interview is shown but **disabled**, e.g. "Rohan Kulkarni · Busy 10–11 AM", with a tooltip
  "Busy 10–11 AM (with Ananya Verma)". Times in the picker are in the viewer's display zone.
- If two admins assign at the same moment, the server still refuses the second one with the message below.

## Error messages

| Case                                                                               | Code                   | Message                                                                                                        |
| ---------------------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| Founder / co-founder while the setting is off, candidate, inactive or unknown user | `400 VALIDATION_ERROR` | Choose an active interviewer. Founders are not interviewers unless "Founders can interview" is on in Settings. |
| Same, while the setting is on                                                      | `400 VALIDATION_ERROR` | Choose an active interviewer, founder or co-founder.                                                           |
| Interviewer busy at that time                                                      | `409 CONFLICT`         | `<Name> already has an interview 10–11 AM IST (with <Candidate>). Choose another interviewer or time.`         |
| Booking not confirmed                                                              | `409 CONFLICT`         | Only confirmed bookings can be assigned.                                                                       |

The busy message always uses IST (the programme's home zone), formatted with `formatTimeRange` from
`shared/datetime.ts`, so the API, the demo and emails agree.

## Wording

- Founders' own interview list is titled **My interviews** ("Interviews you are assigned to as an
  interviewer"); interviewers keep **My schedule**.
- The founders' navigation has no interviewer schedule unless the setting is on.
- The Settings page header reads "Who can join, who interviews, when candidates can book, and how interviews
  are scored."

## Decisions

- **Default off.** The owner's rule: founders are administrators, not interviewers. The setting exists for
  small cohorts where a founder must step in.
- **No data migration.** Existing founder assignments are kept rather than silently cleared, so no interview
  loses its interviewer; admins reassign when convenient.
- **Server is the authority.** The picker only prevents the common mistake; the API re-checks both rules on
  every assignment, so a stale page or a race cannot create a double booking.
- **Slot interviewer pools** (`slot_interviewers`, imported from the old sheet) are not written by any route
  today and do not limit assignment; the rule above applies to each booking.
- **Reports** list whoever actually held or scored interviews, founders included for past data; they are
  history, not a picker.

## Tests

- API: `api/src/routes/interviewer-assignment.test.ts` (setting default and validation, founders refused then
  allowed, existing founder assignment readable and reassignable, two-seat slot needs two interviewers, exact
  busy message); `api-e2e/api.e2e.test.ts` (busy message and founders refused against the real Worker).
- UI and demo: `tests/unit/interviewer-assignment.test.tsx` (rule, picker options incl. busy reason and
  founder labels, nav item, demo adapter, Settings switch and Bookings picker in the app).
- Browser: `e2e/full/02-settings.spec.ts` (switch), `e2e/full/05-admin-bookings.spec.ts` (picker has no
  founders).
