# Data Model

Sources of truth:

- D1 schema (Drizzle): `api/src/db/schema.ts`
- SQL migrations (applied with `wrangler d1 migrations apply`): `migrations/`
- Shared API types: `shared/types.ts`; frontend DTOs: `src/types/domain.ts`
- Frontend schema metadata (used by the in-browser demo adapter): `src/services/schema.ts`

## Common Conventions

- **IDs:** Immutable prefixed UUID substrings (`usr_`, `slt_`, `bkg_`, `evl_`, `wtl_`, `swr_`, `crq_`, `dmo_`, `ntf_`, `aud_`, `otp_`).
- **Timestamps:** UTC ISO-8601 strings (`created_at`, `updated_at`; `createdAt`/`updatedAt` in the API).
- **Integrity:** D1 enforces foreign keys, and the migrations add constraints and triggers for slot capacity, booking uniqueness and slot counters. Writes carry idempotency keys.
- **Immutability:** `audit_logs` is append-only; secrets/tokens are redacted before serialization.

## Tables

| Table                     | Primary Key                 | Prefix | Purpose                                                   |
| :------------------------ | :-------------------------- | :----- | :-------------------------------------------------------- |
| `users`                   | `id`                        | `usr`  | Accounts, roles, verification & status                    |
| `sessions`                | `token_hash`                | —      | Hashed opaque sessions & revocations                      |
| `auth_challenges`         | `id`                        | `otp`  | Hashed 6-digit email OTPs with TTL & attempt count        |
| `interview_slots`         | `id`                        | `slt`  | Saturday 09:00–20:00 IST slots (45/60m + buffer)          |
| `slot_interviewers`       | `(slot_id, interviewer_id)` | —      | Interviewers assigned to a slot                           |
| `bookings`                | `id`                        | `bkg`  | Confirmed/cancelled/rescheduled bookings + idempotencyKey |
| `evaluations`             | `id`                        | `evl`  | Structured scorecards, privateNotes & published flag      |
| `waitlists`               | `id`                        | `wtl`  | FIFO waitlist queue & offer expiry                        |
| `slot_switch_requests`    | `id`                        | `swr`  | Swaps and admin slot requests (SLOT_SWAPS.md)             |
| `change_requests`         | `id`                        | `crq`  | Technical operations CR lifecycle                         |
| `technical_demos`         | `id`                        | `dmo`  | Scheduled team demos                                      |
| `notifications`           | `id`                        | `ntf`  | Idempotent email queue with retry backoff                 |
| `audit_logs`              | `id`                        | `aud`  | Append-only redacted audit trail                          |
| `system_settings`         | `key`                       | —      | Global runtime policy (open/close, cutoffs, rubric)       |
| `access_requests`         | `id`                        | `acr`  | Requests to join from verified emails (migration 0011)    |
| `access_request_attempts` | `id`                        | `ara`  | HMAC-keyed anti-abuse counters for access requests        |
| `user_email_aliases`      | `email` (NOCASE)            | —      | Old emails of merged-away accounts (migration 0012)       |
| `account_merges`          | `id`                        | `mrg`  | One row per account merge: guard + recovery record        |

`system_settings` also holds bookkeeping keys that are not platform settings (`parseSettings` ignores them): `retentionLastRunAt` (daily cleanup, RUNBOOK.md), `backupWeeklyLastRunAt` and `backupState` (weekly backup claim and the current or last run, [BACKUPS.md](BACKUPS.md)). No migration was needed for them.

`users.timezone_source` (migration 0009, `TEXT NOT NULL DEFAULT 'default'`, CHECK `default|auto|manual`) records where `users.timezone` came from; rows whose zone was not India at migration time were backfilled to `manual`. See [API_CONTRACT.md](API_CONTRACT.md#time-zones-migration-0009).

`users.merged_into_id` (`REFERENCES users(id)`) and `users.merged_at` (migration 0012, ADD COLUMN, NULL by default) mark an account merged into another one; such a row is `SUSPENDED` with the email `merged+<id>@invalid.local` and is hidden from user lists unless asked for. `user_email_aliases` holds its old address for the kept account; triggers keep an address unique across `users.email` and the aliases (`EMAIL_IS_ALIAS`). `account_merges` (`UNIQUE(remove_id)`) records each merge. Every users foreign key has a merge rule (`USER_FK_RULES` in `api/src/services/merge.ts`, enforced by a test). See [ACCOUNT_MERGE.md](ACCOUNT_MERGE.md).

`users.username` and `users.username_changed_at` (migration 0014, both `TEXT NULL`) hold the name other candidates see and when it last changed; a unique index on `username COLLATE NOCASE` (where set) keeps it unique. See [USERNAMES.md](USERNAMES.md).

`audit_logs.severity` (migration 0010, `TEXT NOT NULL DEFAULT 'HIGH'`, CHECK `CRITICAL|HIGH|MEDIUM`) is set from the action (`shared/audit-severity.ts`); existing rows were backfilled by action. Indexes `idx_audit_severity(severity, timestamp_utc)` and `idx_audit_actor(actor_id, timestamp_utc)` back the audit filters. Old sessions, sign-in codes, sent emails and audit entries are deleted daily (`api/src/services/retention.ts`; periods in [RUNBOOK.md](RUNBOOK.md#audit-log-and-data-retention)), so "append-only" means entries are never edited, only expired after 2 years.

`access_requests` (migration 0011): one PENDING row per email (partial UNIQUE index `uq_access_requests_pending_email`), status `PENDING|APPROVED|DENIED|WITHDRAWN|EXPIRED`, `requested_role` always CANDIDATE from requesters, `granted_role`/`user_id`/`decided_by`/`decided_at`/`decision_note`/`note_shared`/`decision_id` from the admin's decision (`user_id` and `decided_by` are `ON DELETE SET NULL`), `ip_hash` an HMAC. `auth_challenges.purpose` (`SIGN_IN|ACCESS_REQUEST`, default `SIGN_IN`) keeps request codes from signing anyone in. Rules and retention: [ACCESS_REQUESTS.md](ACCESS_REQUESTS.md).

Columns are snake_case in D1 and camelCase in the API; see `api/src/db/schema.ts` for each table's columns and indexes. The Sheets-era `candidates` and `interviewers` tabs have no D1 table.

Data from the legacy Google Sheet is imported once with `scripts/migrate-sheets-to-d1.ts`; see [DATA_MIGRATION.md](DATA_MIGRATION.md).
