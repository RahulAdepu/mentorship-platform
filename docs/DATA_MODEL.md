# Data Model

Single source of truth:

- TypeScript types: `src/types/domain.ts`
- Canonical schema metadata: `src/services/schema.ts`
- Google Apps Script repository: `backend/gas/SheetsRepo.gs`
- Idempotent initializer: `backend/gas/Setup.gs`

A unit test (`tests/unit/schema.test.ts`) verifies **column-for-column parity** between `src/services/schema.ts` and `backend/gas/SheetsRepo.gs` so schema drift cannot happen silently.

## Common Conventions

- **IDs:** Immutable prefixed UUID substrings (`usr_`, `slt_`, `bkg_`, `evl_`, `wtl_`, `swr_`, `crq_`, `dmo_`, `ntf_`, `aud_`, `otp_`).
- **Timestamps:** UTC ISO-8601 strings (`createdAt`, `updatedAt`, `timestampUtc`).
- **Concurrency:** `version` integer checked inside `LockService.getScriptLock()` (`CONFLICT` on mismatch).
- **Safety:** `Security.safeSheetCell()` stores every string as plain text. This blocks formula injection and stops Sheets turning values such as `2026-12-26` or `false` into dates and booleans.
- **Meeting links:** Put an interviewer's link in `interviewers.meetingLink` (with their user id in `userId`) to add it to calendar invites. There is no screen for this yet.
- **Immutability:** `audit_logs` is strictly append-only; secrets/tokens are redacted before serialization.

## 15 Normalized Tabs

| Tab Name               | Primary Key | Prefix | Purpose                                                   |
| :--------------------- | :---------- | :----- | :-------------------------------------------------------- |
| `users`                | `id`        | `usr`  | Accounts, roles, verification & status                    |
| `sessions`             | `tokenHash` | —      | SHA-256 hashed opaque sessions & revocations              |
| `auth_challenges`      | `id`        | `otp`  | Hashed 6-digit email OTPs with TTL & attempt count        |
| `candidates`           | `userId`    | —      | Candidate profile metadata & admin-only notes             |
| `interviewers`         | `userId`    | —      | Specialties, daily caps, meeting link & active flag       |
| `interview_slots`      | `id`        | `slt`  | Saturday 09:00–20:00 IST slots (45/60m + buffer)          |
| `bookings`             | `id`        | `bkg`  | Confirmed/cancelled/rescheduled bookings + idempotencyKey |
| `evaluations`          | `id`        | `evl`  | Structured scorecards, privateNotes & published flag      |
| `waitlists`            | `id`        | `wtl`  | FIFO waitlist queue & offer expiry                        |
| `slot_switch_requests` | `id`        | `swr`  | Candidate slot-switch requests & approvals                |
| `change_requests`      | `id`        | `crq`  | Technical operations CR lifecycle                         |
| `technical_demos`      | `id`        | `dmo`  | Scheduled team demos & calendar sync status               |
| `notifications`        | `id`        | `ntf`  | Idempotent Gmail/Calendar queue with retry backoff        |
| `audit_logs`           | `id`        | `aud`  | Append-only redacted audit trail                          |
| `system_settings`      | `key`       | —      | Global runtime policy (open/close, cutoffs, rubric)       |

## Migration Readiness (Future PostgreSQL / Supabase)

Every tab maps 1:1 to a SQL table with foreign keys (`userId`, `slotId`, `bookingId`, `candidateId`, `interviewerId`) and JSONB columns (`*Json`). Swapping Sheets for Postgres only replaces `SheetsRepo.gs` / transport adapter without touching UI components.
