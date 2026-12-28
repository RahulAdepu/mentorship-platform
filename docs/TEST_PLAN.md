# Test plan and verification log

Every change runs the checks below before it is committed. Counts are from 26 December 2026; they grow with each
feature, so treat them as a floor, not an exact target.

## Where to run

Run everything from the repo root in **PowerShell**, using the drive letter in upper case
(`R:\Website\mentorship-platform`). From Git Bash the path comes through as lower-case `r:`, and Vitest then loads
some modules twice and fails in confusing ways.

None of the suites talk to Resend, Google or remote D1. Real email delivery is checked with the smoke checks in
[DEPLOYMENT.md](DEPLOYMENT.md).

## Suites

| Suite                  | Command                                                    | What it covers                                                                                                                                         | Size         |
| :--------------------- | :--------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- | :----------- |
| Unit and integration   | `npm test` (`vitest run`)                                  | Two Vitest projects (`vitest.workspace.ts`), below                                                                                                     | 61 files     |
| - `web` project        | `npx vitest run --project web`                             | `tests/unit/` (UI in jsdom, helpers such as `humanize()`) and `tests/integration/` (the in-browser `LocalDevAdapter`, incl. `contract.test.ts`)        | 27 files/337 |
| - `api` project        | `npx vitest run --project api`                             | `api/src/**/*.test.ts`: Hono Worker routes and services on an in-memory SQLite D1                                                                      | 34 files/393 |
| Smoke (Playwright)     | `npm run test:e2e`                                         | `e2e/smoke.spec.ts` against a production build in `local` mode on port 4321; no network needed. Also runs in CI                                        | 7 tests      |
| Full e2e (Playwright)  | `npm run test:e2e:full`                                    | `e2e/full/`: Chromium → Vite (d1 mode, proxying like Vercel) → `wrangler dev` Worker on a fresh local D1, with a local mail sink. One worker, in order | 47 tests     |
| API e2e (HTTP)         | `powershell -ExecutionPolicy Bypass -File api-e2e/run.ps1` | `api-e2e/*.e2e.test.ts` against `wrangler dev --test-scheduled` on a fresh local D1 and a local mail sink                                              | 6 files/157  |
| Performance (optional) | `node api-e2e/perf/measure.mjs --runs 30`                  | Request timings and D1 query counts; see [PERFORMANCE.md](PERFORMANCE.md)                                                                              | -            |

### Full e2e specs (`e2e/full/`)

`auth.setup.ts` signs every seeded user in once and saves their sessions; the specs then run in this order:

| Spec                                 | Area                                                                                               |
| :----------------------------------- | :------------------------------------------------------------------------------------------------- |
| `01-users-rbac.spec.ts`              | Users and roles: filters, role change, suspend, bulk invite, ownership transfer, co-founder limits |
| `02-settings.spec.ts`                | Registration mode, rubric, "Founders can interview", closing bookings                              |
| `03-schedule.spec.ts`                | Template validation, generating a Saturday, capacity, block and unblock                            |
| `04-candidate-booking.spec.ts`       | Candidate booking, full slots, reschedule, cancel, waiting list, switch requests                   |
| `05-admin-bookings.spec.ts`          | Interviewer assignment, manual booking, waiting list offers, switch approvals, dashboard           |
| `06-interviewer-evaluations.spec.ts` | Interviewer schedule, attendance, scorecards, publishing to the candidate                          |
| `07-ops.spec.ts`                     | Tech Ops: change requests, demos, "Deliver now" notifications, audit trail                         |
| `08-reports.spec.ts`                 | Date-range report and formula-safe CSV exports                                                     |
| `09-access-session.spec.ts`          | Access control, sessions across reloads and tabs, sign-out, dark mode                              |
| `10-responsive.spec.ts`              | Every page at desktop and 390 px phone width; mobile menu panel (see NAVIGATION.md)                |
| `11-profile.spec.ts`                 | My profile                                                                                         |
| `12-access-requests.spec.ts`         | Access requests from the login page and the admin review screen                                    |
| `13-account-merge.spec.ts`           | Merging two accounts; the old email then signs in to the kept account                              |
| `14-slot-swaps.spec.ts`              | Swapping slots between candidates ([Slot swaps](SLOT_SWAPS.md))                                    |

### API e2e suites (`api-e2e/`)

| File                          | Covers                                                         |
| :---------------------------- | :------------------------------------------------------------- |
| `api.e2e.test.ts`             | The main HTTP contract: auth, RBAC, bookings, evaluations, ops |
| `profile.e2e.test.ts`         | My profile and time zone endpoints                             |
| `access-requests.e2e.test.ts` | Access requests, limits and decisions                          |
| `merge.e2e.test.ts`           | Account merge                                                  |
| `audit-retention.e2e.test.ts` | Audit log retention (scheduled job)                            |
| `perf.e2e.test.ts`            | Query-count and pagination budgets                             |

### Ports

The local servers use fixed ports and refuse to start if a port is taken. Before a run, check nothing is listening
(`Get-NetTCPConnection -State Listen -LocalPort 5173,8793,8794,8791,8792`); if another run is using them, wait for it
to finish instead of stopping it.

| Suite    | Ports                                        |
| :------- | :------------------------------------------- |
| Smoke    | 4321 (Vite preview of `dist-e2e/`)           |
| Full e2e | 5173 (Vite), 8793 (Worker), 8794 (mail sink) |
| API e2e  | 8791 (Worker), 8792 (mail sink)              |

## Static checks

Run in CI (`.github/workflows/ci.yml`) together with `npm test` and the smoke suite:

- `npm run lint` (ESLint; the four fast-refresh warnings in `src/components/ui` and `AuthContext.tsx` are known)
- `npm run format:check` (run `npm run format` first to fix)
- `npx tsc --noEmit` (web) and `npx tsc -p api/tsconfig.json --noEmit` (Worker)
- `npm run build`

Not in CI: `npm run knip` reports unused files, exports and dependencies (`knip.json`). Keep it clean: remove dead
code rather than adding ignores, unless the file is a documented script.

## Full verification before a commit

```powershell
npm run lint; npm run format; npm run format:check
npx tsc --noEmit; npx tsc -p api/tsconfig.json --noEmit
npm test
npm run test:e2e
npm run test:e2e:full
powershell -ExecutionPolicy Bypass -File api-e2e/run.ps1
npm run build
npm run knip
```

## Where each feature's tests are listed

Feature docs name the tests that cover them, so a change to a feature shows which tests to update:

- [USERS_ADMIN.md](USERS_ADMIN.md) and [INTERVIEWER_ASSIGNMENT.md](INTERVIEWER_ASSIGNMENT.md): a **Tests** section.
- [ACCOUNT_MERGE.md](ACCOUNT_MERGE.md), [USER_VALIDATION.md](USER_VALIDATION.md), [LEGAL.md](LEGAL.md) and
  [PERFORMANCE.md](PERFORMANCE.md): test files named next to the rules they check.
- Wording rules (for example, statuses shown as words via `humanize()`) are in [GLOSSARY.md](GLOSSARY.md) and
  checked by `tests/unit/status-words.test.ts` and the e2e specs that assert on visible text.

When you add a feature doc, end it with a **Tests** section listing its unit, e2e and API e2e tests.

## Phase history

The log below was written while the app ran on Google Sheets + Apps Script; the GAS backend and its tests have since been removed (see the `sheets-rollback` tag).

| Phase    | Scope                                                                   | Status                        | Verification Summary                                                                                                                                                                                                                                                                                  |
| :------- | :---------------------------------------------------------------------- | :---------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 1  | Foundation (scaffold, docs, UI system, responsive nav, auth foundation) | Complete                      | `tsc --noEmit` passed; Vitest 10/10 passed (2 files); Vite production build passed (`dist/` ~71.4 kB gzip total).                                                                                                                                                                                     |
| Phase 2  | Identity & RBAC                                                         | Complete                      | GAS `Security.gs`/`Rbac.gs` authored; `UsersPage` + self-profile edit built; `tsc --noEmit` passed; Vitest 17/17 passed (4 files); Vite build passed (`dist/` ~76.7 kB gzip total).                                                                                                                   |
| Phase 3  | Data Layer & GAS Sheets Setup                                           | Complete                      | 15-entity domain types, `schema.ts`, `SheetsRepo.gs` (`LockService` + optimistic versioning + formula-safe writes), `Setup.gs`, `Code.gs` router; `tsc --noEmit` passed; Vitest 20/20 passed (exact TS ↔ GAS column parity); Vite build passed (3.44s).                                               |
| Phase 4  | Saturday Interview Booking Engine                                       | Complete                      | Saturday 9 AM–8 PM IST template with default panel breaks (Morning Tea, Lunch, Evening), admin timing/break/open-close/block controls, dual TZ booking UI, concurrency/idempotency/IDOR tests; `tsc --noEmit` passed; Vitest 29/29 passed (7 files); Vite build passed (`dist/` ~86.5 kB gzip total). |
| Phase 5  | Candidate Portal                                                        | Complete                      | Candidate dashboard, interview history, published feedback (drafts & `privateNotes` stripped), FIFO waitlist, slot-switch requests, GAS `bookings.reschedule` parity; `tsc --noEmit` passed; Vitest 32/32 passed (8 files); Vite build passed (`dist/` ~91.4 kB gzip total).                          |
| Phase 6  | Admin Portal (Founder / Co-Founder)                                     | Complete                      | Dashboard, bookings, waitlist, switch approvals, settings and rubric editor. Covered by `contract.test.ts` on both backends and `portals-ui.test.tsx`.                                                                                                                                                |
| Phase 7  | Interviewer Portal                                                      | Complete                      | Schedule, attendance, scorecards, publishing. Tests confirm private notes never reach candidates or exports.                                                                                                                                                                                          |
| Phase 8  | Technical Operations (CRs, Demos, Audit)                                | Complete                      | Change request lifecycle, demos, audit trail. Covered on both backends.                                                                                                                                                                                                                               |
| Phase 9  | Integrations (Gmail, Calendar, ICS, Retry)                              | Built, not run against Google | Queue, retries, dead letters, quota reserve and calendar sync tested with stand-ins (`gas-backend.test.ts`). Real Gmail and Calendar delivery is untested.                                                                                                                                            |
| Phase 10 | Reporting & CSV Exports                                                 | Complete                      | Date-range report and three audited exports. Covered on both backends; download checked in a browser.                                                                                                                                                                                                 |
| Phase 11 | Security & QA Hardening                                                 | Complete                      | Fixed cell coercion, rate-limiter lockout, duplicate slot generation and a setting that could not be turned off. Backend tests run the real `.gs` files. All portals checked in Edge at 1280 px and 375 px.                                                                                           |
| Phase 12 | Production Deployment & Smoke Checks                                    | Not started                   | Needs the owner's Google and hosting accounts. Steps and smoke checks are in DEPLOYMENT.md.                                                                                                                                                                                                           |

Phase 12 (deployment) has since moved to Vercel + Cloudflare Workers + D1; see DEPLOYMENT.md.
