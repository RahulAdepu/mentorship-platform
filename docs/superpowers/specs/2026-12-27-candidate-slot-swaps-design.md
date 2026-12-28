# Candidate slot swaps and admin-arranged slot changes — design

Date: 2026-12-27 · Status: approved by the product owner in conversation.

## Intent

Interviews are one-to-one. Changing slots is rare. When Ram wants Tony's time, the two candidates should be able to
settle it themselves, without an administrator. When no one will swap, Ram can still ask an administrator to find him
another time.

## Goals

1. **One seat per slot, always.** Slot capacity is fixed at 1. Capacity can no longer be changed in settings, in
   Schedule, or through the API.
2. **The holder's name shows on a booked slot.** Other candidates see "Booked by Tony S." (first name and last
   initial only). A candidate's own slot shows "Your slot" (already built).
3. **Swaps between candidates.** Ram presses **Request swap** on Tony's slot and adds a short note. Tony gets an email
   and sees the request on his home page and on the Slot switches tab, with **Accept** and **Decline**.
   Accepting swaps both bookings in one atomic step. No administrator is involved.
4. **Ask an administrator for a different slot.** This is the existing switch request. An administrator can now
   approve it into *any* free slot, not only the one the candidate asked for. That covers the case where the slot
   Ram asked for is taken.

## Non-goals

- Swaps that involve more than two people, or chains of swaps.
- Administrators approving swaps (they see them in the audit log only).
- Showing full names, emails or any other detail of other candidates.

## Rules and edge cases

- One open request (swap or admin) per booking at a time. This is the existing rule, now applied to both kinds.
- A swap can only be requested while both bookings are CONFIRMED, both slots are before their booking cut-off, and the
  target slot holds another candidate's booking.
- Accepting checks the same things again. If either booking changed or either cut-off has passed, the request fails
  with a clear message and becomes EXPIRED.
- When either booking is cancelled, rescheduled or moved, every open request that involves it closes. Its own
  requests become CANCELLED and requests made to it become EXPIRED.
- A request that is still pending at the earlier slot's cut-off is shown and treated as EXPIRED.
- Tony may have his own outgoing request. Accepting Ram's swap closes Tony's outgoing request, because his booking
  moved.
- Two people asking Tony at once: Tony accepts one, and the others become EXPIRED.
- The swap is done as one D1 batch: close both bookings (RESCHEDULED), then insert the two new CONFIRMED bookings with
  their slots exchanged. The `BOOKING_NOT_CONFIRMED` trigger aborts the batch if either booking changed at the same
  time. Interviewers are released from both old bookings and auto-assigned to the new ones.
- Emails: `swap.requested` to Tony; `swap.accepted` / `swap.declined` to Ram; both get `booking.rescheduled` for
  their new times.

## Data

The `slot_switch_requests` table is reused. `counterparty_booking_id` set to a booking means it's a swap;
NULL means it's an admin request. Statuses: PENDING, APPROVED (done), REJECTED (declined/rejected), CANCELLED (withdrawn),
EXPIRED. The status column has no CHECK constraint, so no table change is needed. Migration 0013 sets
capacity to 1 on every unbooked or single-booked future slot. Its counterpart in code is a validator that fixes
capacity at 1.

## Approaches considered

- **Reuse switch requests with a counterparty field (chosen).** The column and the "accepted by other candidate"
  status already exist. One list, one rule for "one open request", and one history tab.
- **A separate swaps table.** Cleaner to read, but it duplicates the open-request rule and the cleanup on cancel.
- **Swap by updating `slot_id` in place.** Fewer rows, but it loses the RESCHEDULED history and breaks
  `rescheduled_from_id`, emails and reminders, which all key off new bookings.

## Privacy

Candidates now see other candidates' first name and last initial on booked slots. The privacy policy line
"Candidates do not see other candidates' information" changes to say exactly this.

## Left to the builder

Exact copy, component layout, and which tests go where. Follow the existing patterns in `bookings.ts`, `admin.ts`,
the local adapters and `CandidateHistoryPage.tsx`.
