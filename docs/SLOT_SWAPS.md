# Slot swaps

Interviews are one-to-one, so every slot seats one candidate. A candidate who wants another time can **swap** with the
candidate who holds it (the two settle it themselves), or **ask an administrator** for a different slot.

Code: `api/src/routes/bookings.ts`, `api/src/services/switch-requests.ts`, `api/src/routes/admin.ts`,
`src/features/booking/CandidateBookingPage.tsx`, `src/features/candidate/IncomingSwaps.tsx`. The in-browser local
adapter (`src/services/adapters/`) mirrors the server rules.

## One seat per slot

The seat rule, migration `0013_one_seat_per_slot.sql` and the handling of older two-seat slots are described in
[Schedule settings › Seats per slot](SCHEDULE_SETTINGS.md#seats-per-slot).

## What candidates see

On the slot list:

| Slot                                 | Shows                                                |
| ------------------------------------ | ---------------------------------------------------- |
| Your own booking                     | **Your slot**                                        |
| Booked by someone else               | **Full**, "Booked by @tony_dev"                      |
| Booked by someone else, you can swap | The above and a **Request swap** button              |
| Same, while you have an open request | The button reads **Request pending** and is disabled |
| Booked by someone else, past cut-off | **Closed**, "Booked by @tony_dev" (no button)        |

After a slot's booking cut-off its badge reads **Closed** whether or not it is booked; "Booked by …" still shows on a
booked slot.

**Request swap** appears when you have an upcoming booking, you are not in the middle of rescheduling it, the other
slot is booked, and neither slot is past its booking cut-off.

Only the holder's chosen username is shown (`@tony_dev`, see [USERNAMES.md](USERNAMES.md)); a holder who has not
chosen one yet shows as **Booked**, and the swap screens then say "the holder" or "another candidate". Candidates need a username before they can book or send a request. `GET /api/slots` returns `holderName` and `heldByMe`, never another candidate's
full name, email or id (`formatHandle` in `shared/username.ts`).

## Swapping

1. Ram presses **Request swap** on Tony's slot and writes a short note (3 characters or more).
2. Tony gets an email. The request appears under **Swap requests for you** on his home page and on
   **History › Slot switches**, with **Accept** and **Decline**. Both ask for confirmation.
   Tony sees Ram's @username, both interview times in his own time zone ("your Sat, Jan 2 · 10–11 AM EST for their
   Sat, Jan 2 · 8–9 AM EST") and the note. The confirm dialog repeats the time he would move to. Ram's own list and
   the administrator's list show the times the same way. (The email only says a request is waiting; the times are in
   the app.)
3. **Accept:** the two bookings trade slots at once. No administrator is involved. Both candidates get the
   "Interview moved" email with their new time.
4. **Decline:** nothing moves, and Ram gets an email.

Ram sees the request under **Slot switches** and can **Cancel** it while it is pending.

An accepted swap works like a reschedule for each candidate: the old booking becomes Rescheduled, a new Confirmed
booking is created (keeping the topic note), interviewers are released and auto-assigned again
([Interviewer assignment](INTERVIEWER_ASSIGNMENT.md)), and either candidate's waiting-list entry (Waiting or
Offered) for the Saturday they move to becomes Converted.

## Asking an administrator

**History › Slot switches › Request a slot switch**: choose any other interview slot that is not blocked or cancelled,
including a taken one, and give a reason.

An administrator sees it on **Bookings › Switch requests**. **Approve** has a **Move to** list of free slots; the
requested slot is preselected when it is free, and any other free slot can be chosen. **Reject** needs a note and
emails the candidate. Swaps appear in the same list, read-only ("Swap between {name} (@user) and {name} (@user)"), and are not counted as waiting for
review. Trying to review one returns "Candidates settle swaps themselves."

## Rules and edge cases

- **One open request per booking**, swap or admin.
- A swap needs both bookings Confirmed and both slots before their booking cut-off, when it is requested and again
  when it is accepted. The target slot must hold another candidate's booking.
- Both slots must be **Open or Full**, when the swap is requested and again when it is accepted. A blocked slot (on
  either side) is refused with "That slot can't be swapped right now." Declining still works.
- **Older multi-seat slots** (capacity above 1, from before one seat per slot) cannot be swapped, on either side:
  "This slot can't be swapped; ask an administrator." Such a slot gives up each seat as it is released, so an
  exchange could not refill it. The candidate can still ask an administrator. The check runs at request and at
  accept; if a seat is lost inside the accept batch anyway, the answer is "One of the bookings changed. Refresh and
  try again." and nothing moves.
- A pending swap closes at the **earlier** of the two cut-offs. It then reads **Expired** and cannot be answered or
  cancelled. Admin requests do not expire.
- Only the candidate whose booking was asked for can answer.
- Two people ask Tony: he accepts one, the other becomes Expired.
- Tony has his own open request and accepts Ram's: Tony's request becomes Cancelled, because his booking moved.
- The accept is one D1 batch. If either booking changed, or the request was answered or cancelled at the same moment,
  nothing is changed and the person sees a message saying so.

### What closes an open request

When a booking is cancelled, rescheduled, moved by an approved admin request, swapped, marked for attendance, given a
scorecard, or cancelled by an [account merge](ACCOUNT_MERGE.md):

| Request                          | Becomes   |
| -------------------------------- | --------- |
| Made **from** that booking       | Cancelled |
| A swap asked **of** that booking | Expired   |

A swap that has already passed its cut-off stays Expired (for that reason) when one of its bookings changes later.

### Statuses

| Status    | Meaning                                                     |
| --------- | ----------------------------------------------------------- |
| Pending   | Waiting for the other candidate or an administrator         |
| Approved  | Swap accepted, or admin request approved                    |
| Rejected  | Swap declined, or admin request rejected                    |
| Cancelled | Withdrawn, or the requester's booking changed               |
| Expired   | Swap only: the cut-off passed, or the other booking changed |

`COUNTERPARTY_ACCEPTED` exists only on old rows and counts as open.

## Data and API

Both kinds live in `slot_switch_requests`. `counterparty_booking_id` set means a swap; `NULL` means an admin request.

| Route                                            | Who              | Body / result                                          |
| ------------------------------------------------ | ---------------- | ------------------------------------------------------ |
| `GET /api/bookings/switch-requests`              | Requester        | Own requests, both kinds                               |
| `POST /api/bookings/switch-requests`             | Candidate        | `requesterBookingId`, `targetSlotId`, `reason`, `kind` |
| `GET /api/bookings/switch-requests/incoming`     | Counterparty     | Swaps still waiting for your answer                    |
| `POST /api/bookings/switch-requests/:id/respond` | Counterparty     | `decision`: `ACCEPT` or `DECLINE`                      |
| `DELETE /api/bookings/switch-requests/:id`       | Requester, admin | Cancels an open request                                |
| `GET /api/admin/switch-requests`                 | Admin            | All requests, with `kind`                              |
| `POST /api/admin/switch-requests/:id/review`     | Admin            | `decision`, `reviewNote`, optional `targetSlotId`      |

`kind` is `SWAP` or `ADMIN` (the default).

## Emails

| Template              | Recipient                 | When                                |
| --------------------- | ------------------------- | ----------------------------------- |
| `swap.requested`      | The candidate being asked | A swap is requested                 |
| `swap.declined`       | The requester             | The swap is declined                |
| `booking.rescheduled` | Both candidates           | A swap is accepted                  |
| `booking.rescheduled` | The requester             | An administrator approves a request |
| `switch.rejected`     | The requester             | An administrator rejects a request  |

No email is sent when a request is cancelled or expires. See [Emails](EMAILS.md).

## Audit

`switchRequests.create`, `.cancel`, `.review`, `.swap` (accepted) and `.decline`.
