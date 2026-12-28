# RBAC Permission Matrix

All authorization MUST be enforced server-side using the session-resolved `user.id` and `user.role`. Client-side checks in `src/lib/rbac.ts` exist strictly for UX (hiding unavailable navigation/controls) and are never authoritative.

## Roles

- `FOUNDER`: Primary platform owner with full administrative and ownership-transfer control.
- `CO_FOUNDER`: Near-equal technical & operational administrator; cannot transfer/remove Founder ownership.
- `INTERVIEWER`: Assigned interviews, attendance, structured evaluations, and own submitted feedback only.
- `CANDIDATE`: Own profile, Saturday slot browsing, own bookings/history, published results, slot-switch requests, and waitlist.

## Matrix

| Permission Key             | FOUNDER | CO_FOUNDER |  INTERVIEWER  |   CANDIDATE   | Server Ownership Rule                                       |
| :------------------------- | :-----: | :--------: | :-----------: | :-----------: | :---------------------------------------------------------- |
| `ownership.manage`         |   Yes   |     No     |      No       |      No       | Founder only                                                |
| `users.manage`             |   Yes   |    Yes     |      No       |      No       | Co-Founder cannot demote/suspend/delete Founder             |
| `settings.manage`          |   Yes   |    Yes     |      No       |      No       | Admin only                                                  |
| `slots.manage`             |   Yes   |    Yes     |      No       |      No       | Admin only                                                  |
| `slots.view`               |   Yes   |    Yes     |      Yes      |      Yes      | Anonymized counts only for Candidate/Interviewer            |
| `bookings.manage_all`      |   Yes   |    Yes     |      No       |      No       | Admin only                                                  |
| `bookings.view_assigned`   |   Yes   |    Yes     |      Yes      |      No       | Interviewer: `booking.interviewerId === user.id`            |
| `bookings.book_self`       |   Yes   |    Yes     |      No       |      Yes      | Candidate: own `candidateId` only, cutoff & capacity checks |
| `evaluations.submit`       |   Yes   |    Yes     |      Yes      |      No       | Interviewer: assigned booking only                          |
| `evaluations.view_private` |   Yes   |    Yes     |   Own only    |     Never     | Never serialize `privateNotes` to Candidate DTO             |
| `evaluations.publish`      |   Yes   |    Yes     |      No       |      No       | Admin only                                                  |
| `results.view_own`         |   Yes   |    Yes     | Own submitted | Own published | Candidate: `isPublished === true` and own booking           |
| `waitlist.manage_all`      |   Yes   |    Yes     |      No       |      No       | Admin only                                                  |
| `waitlist.join_self`       |   Yes   |    Yes     |      No       |      Yes      | Candidate: own `candidateId` only                           |
| `switch_requests.approve`  |   Yes   |    Yes     |      No       |      No       | Admin requests only; swaps are read-only                    |
| `switch_requests.create`   |   Yes   |    Yes     |      No       |      Yes      | Requester must own `requesterBookingId`                     |
| `switch_requests.respond`  |   Yes   |    Yes     |      No       |      Yes      | Accept/decline a swap; must own `counterpartyBookingId`     |
| `ops.cr_manage`            |   Yes   |    Yes     |      No       |      No       | Admin only                                                  |
| `ops.demos_manage`         |   Yes   |    Yes     | View assigned |      No       | Admin manages; Interviewer sees assigned demos              |
| `reports.export`           |   Yes   |    Yes     |      No       |      No       | Formula-safe CSV export, audited                            |
| `audit.view`               |   Yes   |    Yes     |      No       |      No       | Append-only, secrets redacted                               |
| `notifications.manage`     |   Yes   |    Yes     |      No       |      No       | Queue inspection & manual retry                             |
| `users.merge`              |   Yes   |     No     |      No       |      No       | Founder only; never a Founder or yourself; same role        |
| `users.clear_username`     |   Yes   |     No     |      No       |      No       | Founder only; clears a username (docs/USERNAMES.md)         |
| `ops.backups_view`         |   Yes   |    Yes     |      No       |      No       | Backup list and status only; no data (docs/BACKUPS.md)      |
| `ops.backups_run`          |   Yes   |     No     |      No       |      No       | Founder only; 10-minute cooldown; audited CRITICAL          |
