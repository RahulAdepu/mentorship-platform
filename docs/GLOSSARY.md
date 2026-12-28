# Glossary

Standard terms for the Mentorship Interview Platform. Use these words, with this spelling and capitalisation, in
the user interface, emails, documentation and code comments. When a new feature introduces a term, add it here in
the same change.

## Writing conventions

- **Sentence case** for headings, card titles, dialog titles, buttons and menu items: "Interview booking history",
  "Save scorecard", "Book a Saturday interview", "Users and access", "My profile". Proper nouns, role names
  (Founder, Co-Founder), product and document names (Tech Ops, Terms of Service, Privacy Policy) and acronyms keep
  their capitals (IST, CSV, OTP, Google, Saturday).
- **Statuses are shown as words, never as raw codes.** Show "Confirmed", "Waiting", "Bookings open" rather than
  `CONFIRMED`, `WAITING`, `OPEN`. Use `humanize()` and `statusTone()` from `src/features/shared/format.ts`;
  `humanize()` is the only status-to-word helper, and codes whose glossary word differs from the code (`NO_SHOW` →
  "No-show", `COUNTERPARTY_ACCEPTED` → "Accepted by other candidate") are listed in it. Candidates see a slot's
  `OPEN` as "Available". Outcomes use `OUTCOME_LABELS` (`src/lib/evaluations.ts`).
- **Times always carry their zone**: "11:00 AM IST" or the viewer's local zone label. Never show `GMT+5:30`.
- **Plain, polite and specific errors**: say what happened and what to do next ("Ivy Iyer already has an interview
  10–11 AM IST (with Asha Rao). Choose another interviewer or time."). No error codes or stack traces in the UI.
- **No ALL-CAPS** except acronyms and the small uppercase eyebrow labels the design uses (styled with CSS, not
  typed in capitals).

## People and roles

| Term                       | Meaning                                                                                                                                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Founder**                | The owner-administrator of the programme. Full access, including ownership transfer. Code: `FOUNDER`. A Founder is an administrator, not an interviewer, unless **Founders can interview** is turned on in Settings (off by default; see docs/INTERVIEWER_ASSIGNMENT.md). |
| **Co-Founder**             | An administrator with the same day-to-day powers as the Founder except ownership transfer. Code: `CO_FOUNDER`. UI label "Co-Founder".                                                                                                                                     |
| **Administrator** (admin)  | Collective term for Founders and Co-Founders. Use in policies and help text; the UI shows the specific role.                                                                                                                                                              |
| **Interviewer**            | Runs interviews, marks attendance and writes evaluations for the interviews assigned to them. Code: `INTERVIEWER`.                                                                                                                                                        |
| **Candidate**              | A mentee who books interview slots and receives published feedback. Code: `CANDIDATE`.                                                                                                                                                                                    |
| **Staff**                  | Administrators and interviewers together (everyone who is not a candidate).                                                                                                                                                                                               |
| **User** / **account**     | One person's sign-in identity, keyed by email address. One person should have one account.                                                                                                                                                                                |
| **Invited** (user status)  | An account created by an administrator that has not signed in yet.                                                                                                                                                                                                        |
| **Active** / **Suspended** | Whether an account may sign in. Suspending keeps the records; it does not delete the account.                                                                                                                                                                             |
| **Developer**              | Rahul Adepu, who builds and operates the platform (contact: [github.com/RahulAdepu](https://github.com/RahulAdepu)). Not a role inside the app.                                                                                                                           |

## Scheduling

| Term                           | Meaning                                                                                                                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Interview day**              | A Saturday on which interviews run (by default 9 AM–8 PM IST).                                                                                                                                                  |
| **Slot**                       | One bookable time window on an interview day, e.g. "Slot 5 · 11:15–11:45 AM IST". Has a status: Available (`OPEN`), Full (`FULL`), Blocked (`BLOCKED`) or Cancelled.                                            |
| **Seats** (capacity)           | How many candidates one slot can hold. **Always 1 seat per slot** (1 interview per interviewer per slot). See [Schedule settings](SCHEDULE_SETTINGS.md).                                                        |
| **Available** / **Full**       | What candidates see for a slot: it has a free seat, or it has none. A candidate's own booked slot shows **Your slot** instead of Full. Prefer these words over "open" and "remaining" in candidate-facing text. |
| **Panel break**                | A configured pause in the interview day (e.g. "Morning tea break, 11–11:15 AM IST") during which no slots are generated.                                                                                        |
| **Template**                   | The weekly pattern (hours, slot length, breaks, seats) used to generate slots.                                                                                                                                  |
| **Bookings open** / **closed** | Whether candidates may book slots themselves.                                                                                                                                                                   |
| **Cut-off**                    | The latest time before a slot when a candidate may book, cancel or reschedule it themselves.                                                                                                                    |
| **Booking**                    | A candidate's reservation of a seat in a slot. Statuses: Confirmed, Rescheduled, Cancelled, Completed, No-show.                                                                                                 |
| **Active booking**             | A confirmed booking that has not happened yet. A candidate may hold a limited number (default 1).                                                                                                               |
| **Manual booking**             | A booking made by an administrator for a candidate.                                                                                                                                                             |
| **Assignment**                 | Linking an interviewer to a booking. An interviewer cannot be assigned two interviews at the same time.                                                                                                         |
| **Attendance**                 | Marked by the interviewer: Not marked (`PENDING`), Present, Late, No-show, Excused.                                                                                                                             |
| **Waitlist** (waiting list)    | A queue of candidates for a full interview day. Entry statuses: Waiting, Offered (a seat is held for them for a limited time), Converted (they booked), Expired, Cancelled.                                     |
| **Switch request**             | A candidate's request to change slot: a swap request, or an admin request for an administrator to move them. Statuses: Pending, Approved, Rejected, Cancelled, Expired. See [Slot swaps](SLOT_SWAPS.md).        |
| **Username**                   | The unique name a candidate chooses, shown to other candidates as `@tony_dev`. Say "username", not "handle" or "display name". See [Usernames](USERNAMES.md).                                                   |
| **Swap request**               | A switch request asking the candidate who holds a slot to trade. Only that candidate accepts or declines; no administrator is involved.                                                                         |
| **Expired** (swap)             | A swap request that can no longer be answered: a booking cut-off passed, or the other booking changed.                                                                                                          |
| **IST**                        | India Standard Time (UTC+5:30), the programme's reference zone. Users can view times in their own zone or switch to IST.                                                                                        |

## Evaluations

| Term                           | Meaning                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Evaluation** / **Scorecard** | The interviewer's structured assessment of one interview: criteria scores, an outcome and written feedback. "Scorecard" is the form; "evaluation" the record. |
| **Criteria**                   | The scored dimensions on a scorecard (1–5 each), configured in Settings.                                                                                      |
| **Outcome**                    | The recommendation: Strong yes, Yes, Maybe, No.                                                                                                               |
| **Feedback for the candidate** | Text the candidate will see once the evaluation is published.                                                                                                 |
| **Private notes**              | Staff-only text; never shown to candidates.                                                                                                                   |
| **Published**                  | An administrator has released the evaluation to the candidate. Unpublished evaluations are visible to staff only.                                             |

## Access and identity

| Term                    | Meaning                                                                                                                                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Invitation**          | An administrator adds a person's email address and role; that person can then sign in.                                                                                                                                                                   |
| **Access request**      | A request from someone who is not yet on the platform, sent from the login page after verifying their email. An administrator approves or denies it. Statuses: Pending, Approved, Denied, Withdrawn, Expired. See [Access requests](ACCESS_REQUESTS.md). |
| **One-time code** (OTP) | The 6-digit code emailed for passwordless sign-in. Say "verification code" or "sign-in code" in the UI.                                                                                                                                                  |
| **Google sign-in**      | Signing in with the Google account that uses the same, already-registered email address.                                                                                                                                                                 |
| **Session**             | A signed-in browser. Ends on sign-out or after 24 hours (72 hours for administrators).                                                                                                                                                                   |
| **Account merge**       | Combining two accounts that belong to the same person: one is kept, the other's records move to it and it is removed.                                                                                                                                    |
| **Ownership transfer**  | Handing the Founder role to another user; only the Founder can do it.                                                                                                                                                                                    |

## Operations and records

| Term                              | Meaning                                                                                                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Audit event** (audit log entry) | A record of an important action: who did what, to what, and when. Has an importance level (Critical, High, Medium, Low). Kept for 2 years. See [Runbook](RUNBOOK.md). |
| **Notification**                  | An email the platform sends (sign-in code, booking confirmation, reminder). Statuses: Pending, Sent, Failed, Dead letter (gave up after retries).                     |
| **Change request**                | A tracked request to change the platform itself (Tech Ops). Statuses: Proposed, Triaged, In progress, In review, Approved, Deployed, Rejected.                        |
| **Demo**                          | A scheduled demo session tracked in Tech Ops.                                                                                                                         |
| **Retention**                     | How long each kind of record is kept before automatic deletion. See [Runbook](RUNBOOK.md) and the Privacy Policy.                                                     |
| **Report**                        | An aggregate view or CSV export for administrators (Reports page).                                                                                                    |

## Legal

| Term                    | Meaning                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Operator**            | The person who runs the platform and is responsible for it: Rahul Adepu.                                                      |
| **Terms of Service**    | The agreement for using the platform (`/#/legal/terms`).                                                                      |
| **Privacy Policy**      | How personal information is handled (`/#/legal/privacy`).                                                                     |
| **Sub-processor**       | A service provider that handles personal data for the platform: Cloudflare, Vercel, Resend (and Google for optional sign-in). |
| **All rights reserved** | The code's license: viewing only, no reuse without written permission. See [LICENSE](../LICENSE) and [Legal](LEGAL.md).       |
