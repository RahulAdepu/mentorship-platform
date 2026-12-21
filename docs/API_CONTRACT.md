# API Contract

> TODO: this document still describes the pre-migration Apps Script transport and action names. The current API is the Cloudflare Worker's REST routes under `/health`, `/auth/*` and `/api/*` (see `api/src/index.ts` and `api/src/routes/`), called by `src/services/adapters/d1Adapter.ts`. The permission rules and DTO shapes below still apply.

Legacy transport: HTTPS `POST` to GAS Web App `/exec` with `Content-Type: text/plain;charset=utf-8`.

## Request Envelope

```json
{
  "action": "auth.requestOtp",
  "token": "optional-session-token",
  "requestId": "client-uuid",
  "payload": {}
}
```

## Response Envelope

Success:

```json
{
  "ok": true,
  "requestId": "client-uuid",
  "data": {}
}
```

Error:

```json
{
  "ok": false,
  "requestId": "client-uuid",
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Safe user-facing message"
  }
}
```

## Standard Error Codes

`UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`, `CONFLICT`, `DUPLICATE_BOOKING`, `SLOT_FULL`, `CUTOFF_PASSED`, `RATE_LIMITED`, `BUSY_RETRY`, `INTEGRATION_FAILED`, `INTERNAL_ERROR`.

## Phase 1 Implemented Endpoints

| Action            | Auth Required | Purpose                                                                                                                                                                 |
| :---------------- | :-----------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system.health`   |      No       | Verify API reachability & adapter mode                                                                                                                                  |
| `auth.requestOtp` |      No       | Issue SHA-256 hashed 6-digit OTP to email (rate-limited). Production GAS returns generic `sent: true` response regardless of invite status to prevent user enumeration. |
| `auth.verifyOtp`  |      No       | Verify OTP, create opaque session token, return user DTO                                                                                                                |
| `auth.getSession` |      Yes      | Restore active session and return sanitized user DTO                                                                                                                    |
| `auth.logout`     |      Yes      | Revoke session token server-side                                                                                                                                        |

## Phase 2 Implemented Endpoints (Identity & RBAC)

| Action                    | Allowed Roles           | Ownership / Security Rule                                                              |
| :------------------------ | :---------------------- | :------------------------------------------------------------------------------------- |
| `users.list`              | `FOUNDER`, `CO_FOUNDER` | Filtered sanitized `UserDTO[]`                                                         |
| `users.invite`            | `FOUNDER`, `CO_FOUNDER` | Co-Founder cannot invite `FOUNDER`                                                     |
| `users.updateRole`        | `FOUNDER`, `CO_FOUNDER` | Co-Founder cannot modify Founder or grant `FOUNDER`; cannot demote last active Founder |
| `users.updateStatus`      | `FOUNDER`, `CO_FOUNDER` | Immediate session revocation on `SUSPENDED`; cannot suspend last active Founder        |
| `users.transferOwnership` | `FOUNDER` only          | Requires exact confirmation email match; demotes previous owner to `CO_FOUNDER`        |
| `profile.updateSelf`      | Any authenticated       | Allowlists `fullName` & `timezone` only (blocks mass-assignment)                       |
| `audit.listIdentity`      | `FOUNDER`, `CO_FOUNDER` | Returns sanitized identity audit events                                                |

## Phase 4 Implemented Endpoints (Booking & Schedule Controls)

| Action                   | Allowed Roles                        | Security / Integrity Rule                                                |
| :----------------------- | :----------------------------------- | :----------------------------------------------------------------------- |
| `settings.get`           | Any authenticated                    | Reads runtime window, breaks, cutoffs, open/close flag                   |
| `settings.update`        | `FOUNDER`, `CO_FOUNDER`              | Allowlisted keys, validates hours/duration/buffer                        |
| `slots.list`             | Any authenticated                    | Anonymized seat counts only (no other candidate info)                    |
| `slots.generateSaturday` | `FOUNDER`, `CO_FOUNDER`              | Saturday-only validation, refuses regenerating booked days               |
| `slots.update`           | `FOUNDER`, `CO_FOUNDER`              | Block/unblock/capacity (`capacity >= bookedCount`); breaks stay blocked  |
| `bookings.create`        | `FOUNDER`, `CO_FOUNDER`, `CANDIDATE` | Locked, idempotencyKey dedupe, open-flag, deadline, capacity, max-active |
| `bookings.cancel`        | Own / Admin                          | Mandatory reason, cutoff enforcement for candidates, seat released       |
| `bookings.reschedule`    | Own / Admin                          | Atomic release + book with cutoff & lock (TS + GAS complete)             |
| `bookings.listMine`      | Any authenticated                    | Own bookings only                                                        |
| `bookings.listAll`       | `FOUNDER`, `CO_FOUNDER`              | Admin-only with candidate details                                        |

## Phase 5 Implemented Endpoints (Candidate Portal)

| Action                    | Allowed Roles                        | Security / Privacy Rule                                                     |
| :------------------------ | :----------------------------------- | :-------------------------------------------------------------------------- |
| `results.listMine`        | Any authenticated                    | Own published evaluations only (`privateNotes` & drafts stripped, TS + GAS) |
| `waitlist.listMine`       | Any authenticated                    | Own waitlist entries only                                                   |
| `waitlist.join`           | `FOUNDER`, `CO_FOUNDER`, `CANDIDATE` | Saturday-only, duplicate prevented, FIFO position (TS + GAS)                |
| `waitlist.leave`          | Own / Admin                          | Cancels active waitlist entry                                               |
| `switchRequests.listMine` | Any authenticated                    | Own switch requests only                                                    |
| `switchRequests.create`   | `FOUNDER`, `CO_FOUNDER`, `CANDIDATE` | Must own confirmed booking, no duplicate pending request                    |
| `switchRequests.cancel`   | Own / Admin                          | Cancels pending switch request                                              |

## Phase 6 Endpoints (Admin Portal)

All are `FOUNDER` / `CO_FOUNDER` only.

| Action                       | Rule                                                                                                                                            |
| :--------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin.manualBooking`        | Candidate account, open seat, slot not started. Skips the deadline and the closed flag, keeps the active-booking limit                          |
| `bookings.assignInterviewer` | Confirmed bookings only; refuses overlapping interviews; `null` unassigns                                                                       |
| `waitlist.listAll`           | With candidate names and live queue positions                                                                                                   |
| `waitlist.updateStatus`      | `WAITING` → `OFFERED` / `EXPIRED` / `CANCELLED`; `OFFERED` → `CONVERTED` / `EXPIRED` / `CANCELLED`. Offers last 24 hours and do not hold a seat |
| `switchRequests.listAll`     | With requester names                                                                                                                            |
| `switchRequests.review`      | Approving moves the booking; rejecting needs a note                                                                                             |

## Phase 7 Endpoints (Interviewer Portal)

| Action                    | Allowed Roles                | Rule                                                                  |
| :------------------------ | :--------------------------- | :-------------------------------------------------------------------- |
| `bookings.listAssigned`   | Admins, `INTERVIEWER`        | Interviewers see only their own                                       |
| `bookings.markAttendance` | Admins, assigned interviewer | From 15 minutes before the start; not a no-show once scored           |
| `evaluations.list`        | Admins, `INTERVIEWER`        | Interviewers see only their own; includes `privateNotes`              |
| `evaluations.save`        | Admins, assigned interviewer | Scores checked against the rubric in settings; locked while published |
| `evaluations.publish`     | Admins                       | Needs candidate feedback; can be withdrawn                            |

## Phase 8 Endpoints (Technical Operations)

| Action                                      | Allowed Roles         | Rule                                               |
| :------------------------------------------ | :-------------------- | :------------------------------------------------- |
| `changeRequests.list` / `create` / `update` | Admins                | Status changes follow `CHANGE_REQUEST_TRANSITIONS` |
| `demos.list`                                | Admins, `INTERVIEWER` | Interviewers see demos they present or attend      |
| `demos.create` / `demos.update`             | Admins                | Future start, `http(s)` meeting link               |

## Phase 9 Endpoints (Integrations)

| Action                  | Allowed Roles | Rule                                                                              |
| :---------------------- | :------------ | :-------------------------------------------------------------------------------- |
| `notifications.list`    | Admins        | Latest 200                                                                        |
| `notifications.retry`   | Admins        | `FAILED` or `DEAD_LETTER` only                                                    |
| `notifications.process` | Admins        | Delivers now. Local mode returns `INTEGRATION_FAILED`, as it never sends anything |

## Phase 10 Endpoints (Reporting)

| Action           | Allowed Roles | Rule                                                                                |
| :--------------- | :------------ | :---------------------------------------------------------------------------------- |
| `reports.get`    | Admins        | IST date range                                                                      |
| `reports.export` | Admins        | `bookings`, `evaluations` or `interviewers`; audited; never includes `privateNotes` |

## Rate Limits

120 requests per minute per session, 3 sign-in codes per email per 5 minutes, and 20 self sign-up codes per hour across the platform.
