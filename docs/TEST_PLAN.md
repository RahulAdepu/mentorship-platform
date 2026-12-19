# Test Plan & Verification Log

| Phase | Scope | Status | Verification Summary |
| :--- | :--- | :--- | :--- |
| Phase 1 | Foundation (scaffold, docs, UI system, responsive nav, auth foundation) | Complete | `tsc --noEmit` passed; Vitest 10/10 passed (2 files); Vite production build passed (`dist/` ~71.4 kB gzip total). |
| Phase 2 | Identity & RBAC | Complete | GAS `Security.gs`/`Rbac.gs` authored; `UsersPage` + self-profile edit built; `tsc --noEmit` passed; Vitest 17/17 passed (4 files); Vite build passed (`dist/` ~76.7 kB gzip total). |
| Phase 3 | Data Layer & GAS Sheets Setup | Complete | 15-entity domain types, `schema.ts`, `SheetsRepo.gs` (`LockService` + optimistic versioning + formula-safe writes), `Setup.gs`, `Code.gs` router; `tsc --noEmit` passed; Vitest 20/20 passed (exact TS ↔ GAS column parity); Vite build passed (3.44s). |
| Phase 4 | Saturday Interview Booking Engine | Complete | Saturday 9 AM–8 PM IST template with default panel breaks (Morning Tea, Lunch, Evening), admin timing/break/open-close/block controls, dual TZ booking UI, concurrency/idempotency/IDOR tests; `tsc --noEmit` passed; Vitest 29/29 passed (7 files); Vite build passed (`dist/` ~86.5 kB gzip total). |
| Phase 5 | Candidate Portal | Complete | Candidate dashboard, interview history, published feedback (drafts & `privateNotes` stripped), FIFO waitlist, slot-switch requests, GAS `bookings.reschedule` parity; `tsc --noEmit` passed; Vitest 32/32 passed (8 files); Vite build passed (`dist/` ~91.4 kB gzip total). |
| Phase 6 | Admin Portal (Founder / Co-Founder) | Complete | Dashboard, bookings, waitlist, switch approvals, settings and rubric editor. Covered by `contract.test.ts` on both backends and `portals-ui.test.tsx`. |
| Phase 7 | Interviewer Portal | Complete | Schedule, attendance, scorecards, publishing. Tests confirm private notes never reach candidates or exports. |
| Phase 8 | Technical Operations (CRs, Demos, Audit) | Complete | Change request lifecycle, demos, audit trail. Covered on both backends. |
| Phase 9 | Integrations (Gmail, Calendar, ICS, Retry) | Built, not run against Google | Queue, retries, dead letters, quota reserve and calendar sync tested with stand-ins (`gas-backend.test.ts`). Real Gmail and Calendar delivery is untested. |
| Phase 10 | Reporting & CSV Exports | Complete | Date-range report and three audited exports. Covered on both backends; download checked in a browser. |
| Phase 11 | Security & QA Hardening | Complete | Fixed cell coercion, rate-limiter lockout, duplicate slot generation and a setting that could not be turned off. Backend tests run the real `.gs` files. All portals checked in Edge at 1280 px and 375 px. |
| Phase 12 | Production Deployment & Smoke Checks | Not started | Needs the owner's Google and hosting accounts. Steps and smoke checks are in DEPLOYMENT.md. |

## How the Backend Is Tested

`tests/helpers/gasHarness.ts` loads the real `backend/gas/*.gs` files in Node with in-memory versions of Sheets, Gmail, Calendar, locks and cache. The fake sheet converts strings to dates, numbers and booleans the way Google Sheets does. `contract.test.ts` runs the same scenarios through `GasApiAdapter` and `LocalDevAdapter`.

The stand-ins cannot show Google-side permission prompts, real quotas, run-time limits or response times. The smoke checks in DEPLOYMENT.md cover those.
