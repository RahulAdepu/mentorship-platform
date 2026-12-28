# Candidate usernames Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Candidates choose a unique username before booking; other candidates see `@username` instead of "Tony S.".

**Architecture:** One nullable unique column on `users` (migration 0014), one shared validator in `shared/username.ts`,
`PUT /api/me/username`, server-side `USERNAME_REQUIRED` gate on booking-type actions, a candidate-portal gate screen, and
the holder/swap names switched to `@username`. The local adapter mirrors the Worker.

**Tech Stack:** React 18 + TS + TanStack Query, Hono Worker + Drizzle/D1, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-27-candidate-usernames-design.md`

## Global Constraints

- The format, reserved list, uniqueness, 30-day rule, error codes and messages are exactly as in the spec.
- `shared/username.ts` exports `USERNAME_RULES_TEXT: string`, `normalizeUsername(raw: string): string` (trim),
  `validateUsername(raw: string): string | null` (null = ok, otherwise the user-facing message), `isReservedUsername(u: string): boolean`,
  `formatHandle(u: string | null | undefined): string` (`'@' + u`, or `'Booked'` when empty).
- Candidates never receive another candidate's real name, email or user id. Staff screens keep real names.
- Run vitest from PowerShell (it finds no tests from Git Bash on this drive). No git commits; leave changes unstaged.
- Docs: new `docs/USERNAMES.md`; update `docs/SLOT_SWAPS.md`, GLOSSARY, API_CONTRACT, DATA_MODEL, ACCOUNT_MERGE, the privacy sentence in `src/features/legal/documents.tsx`.

## Review Focus

1. An existing candidate with a booking but no username: their slot shows `Booked` to others, and they are sent to the username screen on next sign-in (Task 1 test `holder without username shows Booked`; Task 2 gate test).
2. Case-insensitive duplicate (`Tony_Dev` vs `tony_dev`) → CONFLICT, including two requests racing (unique index, not only a pre-check).
3. A change within 30 days is refused with the date; the first-time set does not start the 30-day clock.
4. Server refuses booking, reschedule, waitlist join and switch request without a username, even if the UI is bypassed.
5. Merge: the primary keeps its username, or takes the secondary's when it has none, without breaking the unique index.

---

### Task 1: Usernames in the Worker, the shared rules and the local adapter

**Files:** create `migrations/0014_usernames.sql`, `shared/username.ts`, `tests/unit/username.test.ts`, `api/src/routes/usernames.test.ts`. Modify `api/src/db/schema.ts`, `api/src/routes/me.ts` (GET includes `username`, `usernameChangeableAt`; `PUT /username`), `api/src/routes/bookings.ts` (gate for create/reschedule/waitlist/switch request), `api/src/routes/slots.ts` + `api/src/routes/bookings.ts` + `api/src/routes/admin.ts` (holder/swap names via `formatHandle(username)` for candidate viewers; admin keeps real names and gains `username`), `api/src/services/merge.ts` (username rule), the users admin list DTO (add `username`), `src/types/domain.ts`, `src/services/contract.ts` + `d1Adapter.ts` (`setUsername(token, username)`), `localCoreAdapter.ts`/`localDevAdapter.ts` (same behaviour and messages), `src/services/adapters/localMerge.ts`, the demo seed data (give seeded candidates usernames so demos and e2e keep working, except one seeded candidate left without one for the gate test), existing tests that assert "Tony S."-style names.

- [ ] Failing tests: shared validator cases (`'ab'`, `'1tony'`, `'tony-dev'`, 21 chars → messages; `'Tony_Dev'` ok; `'Admin'`, `'support_team'` reserved); API: set username, case-insensitive duplicate → CONFLICT "That username is taken.", change within 30 days → CONFLICT with date, the first set is free; the first change starts the 30 days, `holder without username shows Booked`, slot `holderName === '@tony_dev'`, swap DTO names are handles, booking without username → 409 USERNAME_REQUIRED (also reschedule, waitlist, switch request), merge keeps primary's / adopts secondary's; contract tests mirroring these on the local adapter.
- [ ] RED → implement → GREEN; `npm run typecheck`, `npm run lint`, `npm test`.

### Task 2: Screens, onboarding gate, docs

**Files:** create `src/features/profile/ChooseUsernamePage.tsx` (or similar), `tests/unit/username-ui.test.tsx`, `docs/USERNAMES.md`, an e2e spec in `e2e/full/` (e.g. `15-usernames.spec.ts`). Modify the candidate portal routing/guard so a candidate with no username sees only "Choose your username" (live format hint from `USERNAME_RULES_TEXT`, server errors shown), My profile (show `@username`, change form with the 30-day note), CandidateBookingPage / IncomingSwaps / CandidateHistoryPage / admin BookingsPage wording ("Booked by @tony_dev", "Ask @tony_dev to swap"), admin users list Username column, `src/features/legal/documents.tsx` privacy sentence + `lastUpdated`, the docs listed in Global Constraints, e2e specs that sign in as seeded candidates (seeded usernames from Task 1).

- [ ] Failing unit tests: a candidate without a username is shown the choose screen and can't reach the booking page; after saving they land on candidate home; profile change refused within 30 days shows the date; booking card shows "Booked by @…".
- [ ] RED → implement → GREEN; typecheck, lint, `npm test`, `npm run test:e2e:full`.
