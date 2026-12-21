# Architecture Documentation

## Goals

- Zero unnecessary infrastructure or heavy runtime dependencies.
- Build-ready static SPA deployable to Vercel, Netlify, or GitHub Pages.
- Private Google Sheets storage accessed strictly via Google Apps Script (`PropertiesService` holds Sheet ID and secrets).
- Clean repository/adapter boundary so PostgreSQL/Supabase migration requires zero UI changes.

## Layer Separation

1. **Presentation (`src/components/`, `src/features/`, `src/app/`):** Role-based portals, responsive shell, accessible UI primitives, explicit loading/empty/error/success states.
2. **Client Utilities (`src/lib/`):** Pure TypeScript validators, UTC ↔ IST + browser IANA timezone formatting, RBAC UX helpers (never authoritative), and later ICS/CSV generators.
3. **API Boundary (`src/services/`):** Single typed `ApiClient` backed by either:
   - `gasAdapter.ts`: HTTPS `POST` with `Content-Type: text/plain` JSON body to GAS Web App `/exec` (avoids CORS preflight failures on GAS).
   - `localDevAdapter.ts` (on top of `localCoreAdapter.ts`): Explicitly flagged in-browser adapter for local dev/testing.
4. **Backend (`backend/gas/`):** `Code.gs` (auth, users, route table) → `Security.gs` / `Rbac.gs` guards → business rules in `BookingService`, `AdminService`, `EvaluationService`, `OpsService` and `ReportService` → `SheetsRepo.gs` locked storage. `NotificationService.gs` delivers queued email and calendar events; `Setup.gs` creates the tabs and triggers.

Service handlers take `(actor, payload)`, return plain data, and refuse with `Security.fail(code, message)`. They validate everything before the first write, because Sheets has no transactions.

`localDevAdapter.ts` follows the same rules as the backend. `tests/integration/contract.test.ts` runs one suite against both, so change them together.

## Notification Delivery

Business actions only add rows to `notifications`. A trigger delivers them every 5 minutes, up to 20 per run. Failures retry after 5, 15, 60 and 240 minutes, then become `DEAD_LETTER`; admins can requeue them under Tech Ops. Delivery is at-least-once: if a run dies between sending and recording, that message is sent again. The last 15 emails of the daily quota are kept for sign-in codes.

## Assumptions & Explicit Constraints

- **Hosting:** Both Vercel and GitHub Pages are supported via `HashRouter` and `base: './'`.
- **Auth:** Email OTP (6-digit CSPRNG code, SHA-256 hashed, 10-min TTL, max 5 attempts). Sessions store only SHA-256 token hashes.
- **Quotas:** Free `@gmail.com` limits (~100 emails/day) assumed as worst case; notification queue deduplicates by `eventKey` and retries with backoff.
- **Candidate Signup:** Default `INVITE_ONLY` (configurable via `system_settings`).
- **Concurrency:** GAS mutations run inside `LockService.getScriptLock().waitLock(10000)`.
- **Security:** No public spreadsheet links; no secrets in frontend bundle; strict role-scoped DTOs prevent private interviewer notes from reaching candidates.

## Failure Scenarios

| Dependency      | Risk                                    | Strategy                                                                           |
| :-------------- | :-------------------------------------- | :--------------------------------------------------------------------------------- |
| GAS Web App     | Cold start (1–3s), lock contention      | Clear loading states, retryable `BUSY_RETRY` response, idempotency keys on writes  |
| Google Sheets   | Concurrent edits, formula injection     | `LockService`, version column, prefix untrusted `=`, `+`, `-`, `@` on write/export |
| Gmail           | Daily quota exceeded, transient failure | Persistent `notifications` queue, retry backoff (max 5), `DEAD_LETTER` state       |
| Google Calendar | Sync error, missing permission          | Decoupled from booking commit; status tracked per booking + `.ics` fallback        |
| Timezones/DST   | US/EU DST changes vs fixed IST          | Store UTC ISO-8601 + `dateIst`; format dynamically with `Intl.DateTimeFormat`      |
