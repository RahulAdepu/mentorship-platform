# Architecture Audit

> **Historical record:** this describes the pre-migration Google Sheets + Apps Script system. The GAS code was removed from `main` (see the `sheets-rollback` tag); for the current system see [ARCHITECTURE.md](ARCHITECTURE.md).

> Generated 2026-12-20 — Phase 0 of the Cloudflare D1 migration.

---

## 1. Current Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│  Browser (SPA)                                                   │
│  React 18 + TypeScript + Vite + Tailwind + HashRouter            │
│  Hosted on GitHub Pages (static dist/)                           │
│  Build: tsc --noEmit && vite build  (~37 kB app + 60 kB vendor) │
└────────────────────────┬─────────────────────────────────────────┘
                         │  HTTPS POST (text/plain, JSON body)
                         │  CORS fallback: GET with ?payload=
                         ▼
┌──────────────────────────────────────────────────────────────────┐
│  Google Apps Script Web App  (V8 runtime)                        │
│  Single entrypoint: Code.gs → doPost(e) / doGet(e)              │
│  Services: BookingService, AdminService, EvaluationService,      │
│            OpsService, NotificationService, ReportService        │
│  Auth: OTP via MailApp, session tokens hashed with pepper        │
│  Concurrency: LockService (ScriptLock / UserLock)                │
│  Rate limiting: CacheService (fixed-window per bucket)           │
│  Scheduled: 5-min notification queue + daily maintenance         │
└────────────────────────┬─────────────────────────────────────────┘
                         │  SpreadsheetApp / MailApp / CalendarApp
                         ▼
┌──────────────────────────────────────────────────────────────────┐
│  Private Google Sheet  (15 tabs = tables)                        │
│  Row 1 = header; data rows below; no formulas                    │
│  Strings prefixed with ' to prevent Sheets type coercion         │
│  Optimistic versioning: each record has a `version` column       │
└──────────────────────────────────────────────────────────────────┘
```

### Frontend Stack

| Item      | Detail                                                    |
| --------- | --------------------------------------------------------- |
| Framework | React 18.3 + TypeScript 5.7 (strict)                      |
| Router    | react-router-dom 7.18 (HashRouter, `./` base)             |
| Styling   | Tailwind CSS 3.4 (custom brand palette)                   |
| Icons     | lucide-react                                              |
| Build     | Vite 6.0                                                  |
| Tests     | Vitest 2.1 + Testing Library + jsdom (88 tests, 11 files) |
| Hosting   | GitHub Pages (GitHub Actions CI/CD)                       |

### Backend Stack

| Item       | Detail                                    |
| ---------- | ----------------------------------------- |
| Runtime    | Google Apps Script (V8)                   |
| Database   | Private Google Sheet (15 tabs)            |
| Email      | MailApp.sendEmail()                       |
| Calendar   | CalendarApp (create/update/delete events) |
| Locking    | LockService (ScriptLock for writes)       |
| Caching    | CacheService (rate limit counters)        |
| Triggers   | 5-min notification queue, daily cleanup   |
| Auth       | Email OTP → SHA-256 hashed session tokens |
| Deployment | clasp push + clasp deploy                 |

---

## 2. Database Schema (15 Google Sheet Tabs)

| Tab (Table)            | Primary Key | ID Prefix | Columns                                                                                                                                                                                    | Purpose                        |
| ---------------------- | ----------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| `users`                | `id`        | `usr`     | id, email, fullName, role, emailVerified, status, timezone, lastLoginAt, createdAt, updatedAt, version                                                                                     | All user accounts (4 roles)    |
| `sessions`             | `tokenHash` | —         | tokenHash, userId, expiresAt, revokedAt, createdAt                                                                                                                                         | Active login sessions          |
| `auth_challenges`      | `id`        | `otp`     | id, email, codeHash, expiresAt, attempts, consumedAt, createdAt                                                                                                                            | OTP sign-in codes              |
| `candidates`           | `userId`    | —         | userId, cohort, track, phone, profileLink, adminNotes, status, createdAt, updatedAt, version                                                                                               | Candidate profile extensions   |
| `interviewers`         | `userId`    | —         | userId, specialtiesJson, maxDailyInterviews, meetingLink, isActive, createdAt, updatedAt, version                                                                                          | Interviewer profile extensions |
| `interview_slots`      | `id`        | `slt`     | id, dateIst, startUtc, endUtc, durationMin, bufferMin, capacity, bookedCount, assignedInterviewerIdsJson, slotType, label, status, bookingDeadlineUtc, createdAt, updatedAt, version       | Saturday time slots            |
| `bookings`             | `id`        | `bkg`     | id, slotId, candidateId, interviewerId, status, attendance, topicNote, cancelReason, calendarEventId, calendarSyncStatus, rescheduledFromId, idempotencyKey, createdAt, updatedAt, version | Interview bookings             |
| `evaluations`          | `id`        | `evl`     | id, bookingId, interviewerId, criteriaScoresJson, overallScore, outcome, privateNotes, candidateFeedback, isPublished, publishedAt, publishedBy, createdAt, updatedAt, version             | Interviewer scorecards         |
| `waitlists`            | `id`        | `wtl`     | id, candidateId, targetDateIst, preferredSlotId, status, position, offerExpiresAt, createdAt, updatedAt, version                                                                           | Slot waitlist queue            |
| `slot_switch_requests` | `id`        | `swr`     | id, requesterBookingId, requesterId, targetSlotId, counterpartyBookingId, reason, status, reviewedBy, reviewNote, createdAt, updatedAt, version                                            | Candidate slot-swap requests   |
| `change_requests`      | `id`        | `crq`     | id, title, description, category, priority, status, requestedBy, assignedTo, devNotes, qaNotes, createdAt, updatedAt, version                                                              | Internal change tracking       |
| `technical_demos`      | `id`        | `dmo`     | id, title, presenterId, startUtc, endUtc, meetingLink, attendeeIdsJson, status, summaryNotes, calendarEventId, calendarSyncStatus, createdAt, updatedAt, version                           | Demo scheduling                |
| `notifications`        | `id`        | `ntf`     | id, eventKey, channel, recipientEmail, template, payloadJson, status, attempts, lastError, nextRetryAt, sentAt, createdAt, updatedAt, version                                              | Email/calendar delivery queue  |
| `audit_logs`           | `id`        | `aud`     | id, timestampUtc, actorId, actorRole, action, entityType, entityId, summary, diffSanitizedJson                                                                                             | Append-only audit trail        |
| `system_settings`      | `key`       | —         | key, valueJson, updatedBy, updatedAt                                                                                                                                                       | Platform configuration         |

### Implicit Relationships (no FK enforcement)

- `sessions.userId` → `users.id`
- `bookings.slotId` → `interview_slots.id`
- `bookings.candidateId` → `users.id`
- `bookings.interviewerId` → `users.id`
- `evaluations.bookingId` → `bookings.id`
- `evaluations.interviewerId` → `users.id`
- `waitlists.candidateId` → `users.id`
- `slot_switch_requests.requesterId` → `users.id`
- `change_requests.requestedBy` → `users.id`
- `technical_demos.presenterId` → `users.id`
- `notifications` → various entities via template + payloadJson

---

## 3. API Routes (46 actions)

### Public (no token)

| Action            | Service | Description          |
| ----------------- | ------- | -------------------- |
| `system.health`   | Code.gs | Health check         |
| `auth.requestOtp` | Code.gs | Send OTP email       |
| `auth.verifyOtp`  | Code.gs | Verify OTP → session |

### Authenticated (session token required)

| Action                       | Service             | Min Role            | Description                     |
| ---------------------------- | ------------------- | ------------------- | ------------------------------- |
| `auth.getSession`            | Code.gs             | Any                 | Get current user                |
| `auth.logout`                | Code.gs             | Any                 | Revoke session                  |
| `profile.updateSelf`         | Code.gs             | Any                 | Update own name/timezone        |
| `users.list`                 | Code.gs             | FOUNDER/CO_FOUNDER  | List/search users               |
| `users.invite`               | Code.gs             | FOUNDER/CO_FOUNDER  | Invite new user                 |
| `users.updateRole`           | Code.gs             | FOUNDER/CO_FOUNDER  | Change user role                |
| `users.updateStatus`         | Code.gs             | FOUNDER/CO_FOUNDER  | Activate/suspend user           |
| `users.transferOwnership`    | Code.gs             | FOUNDER             | Transfer Founder role           |
| `audit.listIdentity`         | Code.gs             | FOUNDER/CO_FOUNDER  | Last 200 audit events           |
| `settings.get`               | BookingService      | Any                 | Get platform settings           |
| `settings.update`            | BookingService      | FOUNDER/CO_FOUNDER  | Update settings                 |
| `slots.list`                 | BookingService      | Any                 | List slots by date              |
| `slots.generateSaturday`     | BookingService      | FOUNDER/CO_FOUNDER  | Generate slot template          |
| `slots.update`               | BookingService      | FOUNDER/CO_FOUNDER  | Update slot status/capacity     |
| `bookings.create`            | BookingService      | CANDIDATE+          | Book a slot                     |
| `bookings.cancel`            | BookingService      | CANDIDATE+          | Cancel own booking              |
| `bookings.reschedule`        | BookingService      | CANDIDATE+          | Move to new slot                |
| `bookings.listMine`          | BookingService      | Any                 | Own bookings                    |
| `bookings.listAll`           | BookingService      | FOUNDER/CO_FOUNDER  | All bookings                    |
| `results.listMine`           | BookingService      | Any                 | Own published evaluations       |
| `waitlist.listMine`          | BookingService      | Any                 | Own waitlist entries            |
| `waitlist.join`              | BookingService      | CANDIDATE+          | Join waitlist                   |
| `waitlist.leave`             | BookingService      | CANDIDATE+          | Leave waitlist                  |
| `switchRequests.listMine`    | BookingService      | Any                 | Own switch requests             |
| `switchRequests.create`      | BookingService      | CANDIDATE+          | Request slot switch             |
| `switchRequests.cancel`      | BookingService      | CANDIDATE+          | Cancel switch request           |
| `admin.manualBooking`        | AdminService        | FOUNDER/CO_FOUNDER  | Book on behalf of candidate     |
| `bookings.assignInterviewer` | AdminService        | FOUNDER/CO_FOUNDER  | Assign interviewer to booking   |
| `waitlist.listAll`           | AdminService        | FOUNDER/CO_FOUNDER  | All waitlist entries            |
| `waitlist.updateStatus`      | AdminService        | FOUNDER/CO_FOUNDER  | Manage waitlist                 |
| `switchRequests.listAll`     | AdminService        | FOUNDER/CO_FOUNDER  | All switch requests             |
| `switchRequests.review`      | AdminService        | FOUNDER/CO_FOUNDER  | Approve/reject switch           |
| `bookings.listAssigned`      | EvaluationService   | INTERVIEWER+        | Interviewer's assigned bookings |
| `bookings.markAttendance`    | EvaluationService   | INTERVIEWER+        | Mark attendance                 |
| `evaluations.list`           | EvaluationService   | INTERVIEWER+        | Interviewer's evaluations       |
| `evaluations.save`           | EvaluationService   | INTERVIEWER+        | Save/update scorecard           |
| `evaluations.publish`        | EvaluationService   | FOUNDER/CO_FOUNDER  | Publish to candidate            |
| `changeRequests.list`        | OpsService          | FOUNDER/CO_FOUNDER  | List change requests            |
| `changeRequests.create`      | OpsService          | FOUNDER/CO_FOUNDER  | Create change request           |
| `changeRequests.update`      | OpsService          | FOUNDER/CO_FOUNDER  | Update CR status                |
| `demos.list`                 | OpsService          | FOUNDER/CO_FOUNDER+ | List demos                      |
| `demos.create`               | OpsService          | FOUNDER/CO_FOUNDER+ | Schedule demo                   |
| `demos.update`               | OpsService          | FOUNDER/CO_FOUNDER+ | Update demo                     |
| `notifications.list`         | NotificationService | FOUNDER/CO_FOUNDER  | View queue                      |
| `notifications.retry`        | NotificationService | FOUNDER/CO_FOUNDER  | Retry failed notification       |
| `notifications.process`      | NotificationService | FOUNDER/CO_FOUNDER  | Process queue now               |
| `reports.get`                | ReportService       | FOUNDER/CO_FOUNDER  | Date-range report               |
| `reports.export`             | ReportService       | FOUNDER/CO_FOUNDER  | CSV export                      |

---

## 4. User-Facing Features & Workflows

### Authentication

1. Email OTP sign-in (6-digit code, 10-min TTL, max 5 attempts)
2. Open self-signup mode (auto-creates CANDIDATE accounts)
3. Session tokens (SHA-256 hashed, 24h admin / 7d user TTL)
4. Logout (revoke session)

### Admin Portal (Founder / Co-Founder)

1. **Dashboard** — booking stats, upcoming interviews, slot utilization
2. **Users** — list, invite, change role, change status, transfer ownership
3. **Schedule Manager** — generate Saturday slots, adjust capacity/status/breaks
4. **Bookings** — view all, manual booking, assign interviewer
5. **Waitlist** — view all entries, offer/convert/expire
6. **Switch Requests** — review and approve/reject
7. **Settings** — booking window, duration, capacity, rubric editor, registration mode
8. **Notifications** — view queue, retry failed, process now
9. **Reports** — date-range stats, CSV exports (bookings, evaluations, interviewers)
10. **Audit Trail** — last 200 events

### Interviewer Portal

1. **Schedule** — view assigned bookings, mark attendance
2. **Evaluations** — fill scorecards (rubric-based), save drafts, view own evaluations
3. _Note: publish is admin-only_

### Candidate Portal

1. **Dashboard** — upcoming bookings, quick actions
2. **Book Interview** — browse available Saturday slots, book with topic note
3. **History** — past interviews, published feedback/scores
4. **Waitlist** — join/leave waitlist for a date
5. **Slot Switch** — request slot change, cancel pending requests
6. **ICS Download** — calendar file for booked interviews

### Tech Ops Portal

1. **Change Requests** — CRUD with priority/status lifecycle
2. **Technical Demos** — schedule with calendar sync
3. **Audit Trail** — identity and system events

---

## 5. Bugs & Issues Found

### Critical

| #   | Issue                                                                                                                                                                         | Impact                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1   | **No relational integrity** — Sheets has no foreign keys. Deleting a user doesn't cascade to bookings, evaluations, sessions, etc.                                            | Orphaned records, data inconsistency                  |
| 2   | **Race conditions** — ScriptLock serializes ALL writes globally (not per-entity). Under 20+ concurrent users, lock contention causes `BUSY_RETRY` errors and 10-second waits. | Poor UX under load                                    |
| 3   | **Full table scans** — Every query loads ALL rows via `listAll()`, filters in JS. At 1000+ bookings, every API call reads the entire sheet.                                   | Performance degrades linearly, GAS 6-min timeout risk |
| 4   | **No pagination** — List endpoints return all records. Audit trail is capped at 200, but bookings/users are not.                                                              | Memory pressure, slow responses                       |
| 5   | **GAS execution time limit** — 6 minutes max. A busy notification queue or large export can timeout.                                                                          | Partial processing, lost work                         |

### Moderate

| #   | Issue                                                                                                                                            | Impact                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| 6   | **GAS daily quotas** — 100 emails/day (consumer), 1500 (Workspace). With 20 users booking, the quota can be exhausted in a week.                 | Sign-in codes fail when quota is used up               |
| 7   | **No CSRF protection** — text/plain POST with cookie-less token auth avoids browser CORS preflight but has no CSRF token.                        | Low risk since tokens are in request body, not cookies |
| 8   | **CacheService rate limiter resets** — CacheService has a 25MB limit and entries can be evicted under pressure, resetting rate limit counters.   | Rate limiting can be bypassed                          |
| 9   | **No request logging** — Errors go to Stackdriver but there's no structured request logging with timing, actor, action.                          | Hard to debug production issues                        |
| 10  | **Calendar sync is fire-and-forget** — If CalendarApp fails, the event is marked FAILED but there's no reliable retry for calendar (only email). | Missing calendar invites                               |
| 11  | **Idempotency keys not cleaned up** — Old idempotency keys in bookings table grow forever.                                                       | Storage waste                                          |

### Low / Code Quality

| #   | Issue                                                                                                                                        | Impact                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 12  | **Duplicated RBAC** — Permission map exists in both `Rbac.gs` and `src/lib/rbac.ts`.                                                         | Must update both on role changes   |
| 13  | **No TypeScript on backend** — GAS files are plain JS with no type checking.                                                                 | Type errors caught only at runtime |
| 14  | **JSON columns** — `criteriaScoresJson`, `assignedInterviewerIdsJson`, `attendeeIdsJson`, `payloadJson` are stringified JSON in sheet cells. | Cannot query within them           |
| 15  | **No backup strategy** — Sheets has version history, but no automated backup or export.                                                      | Data loss risk                     |

### Dead Code

- `src/services/adapters/localDevAdapter.ts` and `localCoreAdapter.ts` (2731 lines) — only used in dev mode, tree-shaken from production build. Not dead per se but significant maintenance burden.
- `candidates` and `interviewers` tabs exist in schema but have no UI for profile extension data (cohort, track, phone, specialties, meeting link).

---

## 6. Security Assessment

| Area             | Status      | Notes                                                             |
| ---------------- | ----------- | ----------------------------------------------------------------- |
| Auth             | ✅ Adequate | OTP + hashed sessions, timing-safe compare, pepper                |
| RBAC             | ✅ Good     | Server-enforced, owns-property check on routes                    |
| Input validation | ⚠️ Partial  | `sanitizeText()` on most inputs, but no Zod/schema validation     |
| SQL injection    | N/A         | No SQL — but formula injection is handled via `safeSheetCell()`   |
| Rate limiting    | ⚠️ Fragile  | CacheService-based, can be evicted                                |
| CORS             | ✅ Fixed    | `ANYONE_ANONYMOUS` + text/plain                                   |
| CSP              | ✅ Good     | Set in `index.html` meta tag and `vercel.json`                    |
| Secrets          | ✅ Good     | All in ScriptProperties, never in code                            |
| PII exposure     | ⚠️          | Candidate emails visible to all admins; no field-level encryption |
| Session security | ⚠️          | Token in localStorage, not HttpOnly cookie                        |

---

## 7. Environment & Deploy

| Environment         | Detail                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| Local dev           | `npm run dev` with `VITE_API_MODE=local` → in-memory LocalDevAdapter                                    |
| Production          | GitHub Pages (frontend) + GAS Web App (backend)                                                         |
| CI                  | GitHub Actions: `npm ci` → `npm run build` → deploy to Pages                                            |
| Backend deploy      | `clasp push --force && clasp deploy -i <id>`                                                            |
| Env vars (frontend) | `VITE_API_MODE`, `VITE_GAS_WEB_APP_URL`, `VITE_APP_ENV`                                                 |
| Env vars (backend)  | Script Properties: `SPREADSHEET_ID`, `OTP_PEPPER`, `FOUNDER_EMAIL`, `APP_ENV`, `APP_URL`, `CALENDAR_ID` |
