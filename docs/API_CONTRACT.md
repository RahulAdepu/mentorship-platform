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

| Action                    | Allowed Roles           | Ownership / Security Rule                                                                                                                          |
| :------------------------ | :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users.list`              | `FOUNDER`, `CO_FOUNDER` | Filtered sanitized `UserDTO[]`                                                                                                                     |
| `users.invite`            | `FOUNDER`, `CO_FOUNDER` | Co-Founder cannot invite `FOUNDER`                                                                                                                 |
| `users.updateRole`        | `FOUNDER`, `CO_FOUNDER` | Co-Founder cannot modify Founder or grant `FOUNDER`; cannot demote last active Founder                                                             |
| `users.updateStatus`      | `FOUNDER`, `CO_FOUNDER` | Immediate session revocation on `SUSPENDED`; cannot suspend last active Founder                                                                    |
| `users.transferOwnership` | `FOUNDER` only          | Requires exact confirmation email match; demotes previous owner to `CO_FOUNDER`                                                                    |
| `profile.updateSelf`      | Any authenticated       | Allowlists `fullName` & `timezone` only (blocks mass-assignment)                                                                                   |
| `audit.listIdentity`      | `FOUNDER`, `CO_FOUNDER` | Returns sanitized identity audit events                                                                                                            |
| `users.merge`             | `FOUNDER` only          | `GET /api/users/merge/preview`, `POST /api/users/merge`: typed email + versions; 409 with fresh preview ([ACCOUNT_MERGE.md](ACCOUNT_MERGE.md#api)) |

### Time zones (migration 0009)

`UserDTO` carries `timezone` and `timezoneSource`: `default` (the untouched Asia/Kolkata every account starts with), `auto` (set from the browser) or `manual` (picked in My profile).

- `PATCH /api/me/timezone` `{ timezone }` (any authenticated): the app sends the browser's IANA zone after sign-in and on session load. Applied only when the stored source is `default` or `auto` and the zone differs (aliases such as Asia/Calcutta count as equal); the guard is in the UPDATE. Responds `{ user: UserDTO, applied: boolean }`. Unknown, empty, non-string or over-long zones: `400 VALIDATION_ERROR`. Audit action `profile.timezoneAuto` when applied.
- `PATCH /api/users/profile` and `PUT /api/me/profile`: a `timezone` different from the stored one sets the source to `manual`; it is then never auto-replaced.
- Invites and sign-ups always start as `default`, even when an invite passes a zone.

### Usernames (migration 0014)

- `PUT /api/me/username` `{ username }` (any authenticated) returns the updated `UserDTO`. Errors: `VALIDATION_ERROR` (format or reserved), `CONFLICT` (taken, or changed within 30 days, with the date).
- `GET /api/me/username/suggestions` (any authenticated) returns `{ suggestions: string[] }`: six lowercase ideas (up to three with the first name), none taken in any casing. Usernames are 3–15 characters; bare brand names are refused (`VALIDATION_ERROR`).
- `POST /api/users/:id/clear-username` (Founder only, `users.clear_username`) sets the username to null and returns the `UserDTO`; `username_changed_at` is kept. Errors: `FORBIDDEN`, `NOT_FOUND`, `CONFLICT` (no username, merged account, or a race). Audited `users.clearUsername` (CRITICAL).
- `UserDTO` carries `username` (null until chosen) and `usernameChangeableAt` (null = can change now). The current user's values come from `GET /auth/session` and `POST /auth/verify-otp`; there is no `GET /api/me`.
- `bookings.create`, `bookings.reschedule`, `waitlist.join` and `switchRequests.create` by a candidate without one: `409 USERNAME_REQUIRED`.
- Candidates receive `holderName`, `counterpartyName` and `requesterShortName` as `@username` (`Booked` without one). The admin switch list has real names plus `requesterUsername` and `counterpartyUsername`.

Full rules: [Usernames](USERNAMES.md).

### Audit log (migration 0010)

`GET /api/users/audit` (`audit.view`: Founder, Co-Founder) returns the newest entries first; `data` is still the array and each item now carries `severity` (`CRITICAL` | `HIGH` | `MEDIUM`, from the action: `shared/audit-severity.ts`). Optional query parameters, combinable:

- `severity`: one level or a comma list (`CRITICAL,HIGH`), case-insensitive
- `action`: an exact action (`users.updateRole`) or a prefix ending in a dot (`users.`), or a comma list of up to 10 of them that matches any (`auth.,users.,profile.`; used by the Users page Identity audit tab, [USERS_ADMIN.md](USERS_ADMIN.md))
- `actorId`, `entityType` (lowercase, e.g. `user`, `bookings`)
- `from`, `to`: UTC days `YYYY-MM-DD`, both inclusive; `from` must not be after `to`
- `limit` (default 200, max 1000) and `cursor` (the envelope's `nextCursor`, null on the last page)

Malformed values: `400 VALIDATION_ERROR`. `GET /api/users/:id/detail` audit items also carry `severity`. Levels and retention: [RUNBOOK.md](RUNBOOK.md#audit-log-and-data-retention).

Displayed times: the web app shows every time in the viewer's browser zone, or IST when the "Show IST" switch in the top bar is on (remembered in localStorage; hidden for viewers in India). Formatting is shared with the emails (`shared/datetime.ts`): slots read "Sat, Jan 2 · 9–10 AM", "11 AM–12 PM", "11 PM–12 AM (+1)"; en-US wording and a 12-hour clock everywhere. Booking emails show "When" in IST and "Your time" in the recipient's stored zone.

## Phase 4 Implemented Endpoints (Booking & Schedule Controls)

| Action                   | Allowed Roles                        | Security / Integrity Rule                                                |
| :----------------------- | :----------------------------------- | :----------------------------------------------------------------------- |
| `settings.get`           | Any authenticated                    | Reads runtime window, breaks, cutoffs, open/close flag                   |
| `settings.update`        | `FOUNDER`, `CO_FOUNDER`              | Allowlisted keys, validates hours/duration/buffer                        |
| `slots.list`             | Any authenticated                    | Anonymized seat counts only (no other candidate info)                    |
| `slots.generateSaturday` | `FOUNDER`, `CO_FOUNDER`              | Saturday-only validation, refuses regenerating booked days               |
| `slots.update`           | `FOUNDER`, `CO_FOUNDER`              | Block/unblock/label (`capacity` accepts only 1); breaks stay blocked     |
| `bookings.create`        | `FOUNDER`, `CO_FOUNDER`, `CANDIDATE` | Locked, idempotencyKey dedupe, open-flag, deadline, capacity, max-active |
| `bookings.cancel`        | Own / Admin                          | Mandatory reason, cutoff enforcement for candidates, seat released       |
| `bookings.reschedule`    | Own / Admin                          | Atomic release + book with cutoff & lock (TS + GAS complete)             |
| `bookings.listMine`      | Any authenticated                    | Own bookings only                                                        |
| `bookings.listAll`       | `FOUNDER`, `CO_FOUNDER`              | Admin-only with candidate details                                        |

## Phase 5 Implemented Endpoints (Candidate Portal)

| Action                        | Allowed Roles                        | Security / Privacy Rule                                                     |
| :---------------------------- | :----------------------------------- | :-------------------------------------------------------------------------- |
| `results.listMine`            | Any authenticated                    | Own published evaluations only (`privateNotes` & drafts stripped, TS + GAS) |
| `waitlist.listMine`           | Any authenticated                    | Own waitlist entries only                                                   |
| `waitlist.join`               | `FOUNDER`, `CO_FOUNDER`, `CANDIDATE` | Saturday-only, duplicate prevented, FIFO position (TS + GAS)                |
| `waitlist.leave`              | Own / Admin                          | Cancels active waitlist entry                                               |
| `switchRequests.listMine`     | Any authenticated                    | Own switch requests only                                                    |
| `switchRequests.create`       | `FOUNDER`, `CO_FOUNDER`, `CANDIDATE` | Must own confirmed booking, no duplicate pending request                    |
| `switchRequests.cancel`       | Own / Admin                          | Cancels pending switch request                                              |
| `switchRequests.listIncoming` | Any authenticated                    | Swaps asked of the actor's confirmed bookings that are still pending        |
| `switchRequests.respond`      | `FOUNDER`, `CO_FOUNDER`, `CANDIDATE` | Accept or decline; must own `counterpartyBookingId`                         |

## Phase 6 Endpoints (Admin Portal)

All are `FOUNDER` / `CO_FOUNDER` only.

| Action                       | Rule                                                                                                                                                      |
| :--------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin.manualBooking`        | Candidate account, open seat, slot not started. Skips the deadline and the closed flag, keeps the active-booking limit                                    |
| `bookings.assignInterviewer` | Confirmed bookings only; refuses overlapping interviews; `null` unassigns                                                                                 |
| `waitlist.listAll`           | With candidate names and live queue positions                                                                                                             |
| `waitlist.updateStatus`      | `WAITING` → `OFFERED` / `EXPIRED` / `CANCELLED`; `OFFERED` → `CONVERTED` / `EXPIRED` / `CANCELLED`. Offers last 24 hours and do not hold a seat           |
| `switchRequests.listAll`     | With requester names                                                                                                                                      |
| `switchRequests.review`      | Admin requests only (swaps: `CONFLICT`). Approving moves the booking to the requested slot, or to the free slot in `targetSlotId`; rejecting needs a note |

Switch request routes, bodies and the swap rules: [Slot swaps](SLOT_SWAPS.md#data-and-api).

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

**Backups** ([BACKUPS.md](BACKUPS.md)): `GET /api/ops/backups` (`ops.backups_view`: Founder, Co-Founder) returns `BackupListDTO` (`shared/backups.ts`): `{ configured, environment, schedule, retentionCount, encryption, current: BackupRunDTO | null, backups: BackupSummaryDTO[] }`, newest first, no table data. `POST /api/ops/backups` (`ops.backups_run`: Founder) starts a manual backup and runs its first step: `201 { id, status, finished }`; `429 RATE_LIMITED` within 10 minutes of the previous start; `409 CONFLICT` while one runs or when no bucket is bound; `502 INTEGRATION_FAILED` for a malformed `BACKUP_ENCRYPTION_KEY`. Audit: `ops.backupManual` (CRITICAL), `ops.backup` (MEDIUM, system).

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
