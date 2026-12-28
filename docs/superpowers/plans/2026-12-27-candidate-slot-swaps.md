# Candidate slot swaps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Slots seat one candidate. A booked slot shows its holder as "Tony S.". Candidates can swap slots with each other, with no admin involved. Admins can approve a "different slot" request into any free slot.

**Architecture:** Reuse `slot_switch_requests`. A row with `counterparty_booking_id` set is a peer swap; NULL means an
admin request. The Worker (`api/src/routes/bookings.ts`, `admin.ts`, `slots.ts`) is the real backend. The in-browser
local adapter (`src/services/adapters/localCoreAdapter.ts` + `localDevAdapter.ts`) mirrors it and is covered by
`tests/integration/contract.test.ts`. The swap runs as one D1 batch, and triggers keep slot counters and guard
concurrent changes.

**Tech Stack:** React 18 + TS + TanStack Query, Hono Worker + Drizzle over D1, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-27-candidate-slot-swaps-design.md`

## Global Constraints

- Capacity per slot is always 1. Any API value other than 1 → `VALIDATION_ERROR` "Each slot seats one candidate."
- Other candidates' names are shown only as first name + last initial: "Tony Stark" → "Tony S."; a single word → itself; empty → "Another candidate".
- No admin step in a swap. Admins only see swaps in the switch list (read-only) and the audit log.
- One open request (swap or admin) per requester booking (existing rule).
- Statuses: `PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`, `EXPIRED`. `COUNTERPARTY_ACCEPTED` stays in the type for old rows only.
- Every feature ships with a docs page (project rule): `docs/SLOT_SWAPS.md`.
- Run `npx prettier --write` on touched files; `npm run typecheck`, `npm run lint`, `npm test` (web + api workspaces via vitest.workspace.ts) must pass.

## Shared interfaces (all tasks)

```ts
// shared/display-name.ts
export function shortName(fullName: string | null | undefined): string;

// src/types/domain.ts additions
export type SwitchRequestStatus = 'PENDING' | 'COUNTERPARTY_ACCEPTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';
export type SwitchRequestKind = 'SWAP' | 'ADMIN';
SlotDTO.holderName: string | null;        // short name of the CONFIRMED booking's candidate; null when free/break
SlotDTO.heldByMe: boolean;                // true when the viewer holds the CONFIRMED booking
SlotSwitchRequestDTO.kind: SwitchRequestKind;
SlotSwitchRequestDTO.counterpartyBookingId: string | null;
SlotSwitchRequestDTO.counterpartyName: string | null;   // short name (for the requester's view)
SlotSwitchRequestDTO.requesterShortName: string | null; // short name (for the counterparty's view)
SlotSwitchRequestDTO.expiresAt: string | null;          // earlier of the two slots' bookingDeadlineUtc; null for ADMIN

// src/services/contract.ts
CreateSwitchRequestPayload { requesterBookingId; targetSlotId; reason; kind?: SwitchRequestKind } // default 'ADMIN'
RespondSwapPayload { switchRequestId: string; decision: 'ACCEPT' | 'DECLINE' }
ReviewSwitchRequestPayload gains: targetSlotId?: string   // admin may approve into another free slot
ApiAdapter gains:
  listIncomingSwapRequests(token): Promise<ApiResult<SlotSwitchRequestDTO[]>>
  respondToSwapRequest(token, payload: RespondSwapPayload): Promise<ApiResult<SlotSwitchRequestDTO>>

// Worker routes
GET  /api/bookings/switch-requests/incoming          → PENDING swaps whose counterparty booking is the actor's
POST /api/bookings/switch-requests/:id/respond       → body { decision }
POST /api/admin/switch-requests/:id/review           → body gains optional targetSlotId; refuses kind SWAP (CONFLICT)

// Email templates (api/src/services/system-emails.ts)
'swap.requested' → counterparty; 'swap.declined' → requester; on accept both get 'booking.rescheduled'.

// Hooks (src/hooks/useBookings.ts)
useIncomingSwapRequests(token), useRespondToSwap(token)
```

Expiry: a PENDING swap whose `expiresAt` has passed is returned as `EXPIRED`, and responding to it fails with
`CUTOFF_PASSED` "The swap window has closed." Expiry is computed when the row is read; nothing changes in storage.

## Review Focus

1. Tony cancels after Ram asked → Ram's request shows Expired and Tony's incoming card disappears (Task 3 test `cancelling counterparty booking expires incoming swaps`).
2. Ram and Priya both ask Tony; Tony accepts Ram's → Priya's becomes Expired (Task 3 test `accepting one swap expires the others`).
3. Tony has his own outgoing admin request, then accepts a swap → his outgoing request closes as Cancelled (Task 3 test `accepting closes the counterparty's own open request`).
4. Cut-off passes while the swap is pending → Accept refused with CUTOFF_PASSED (Task 3 test `respond after cutoff fails`).
5. A candidate never receives the full name, email or id of another candidate from `/api/slots` (Task 2 test `slot list exposes only short holder name`).

---

### Task 1: One seat per slot

**Files:**

- Create: `migrations/0013_one_seat_per_slot.sql`
- Modify: `api/src/db/schema.ts` (capacity default 1), `api/src/routes/settings.ts:76`, `api/src/routes/slots.ts:401-406`, `src/services/adapters/localCoreAdapter.ts` / `localDevAdapter.ts` (same capacity rule), `src/features/booking/ScheduleManagerPage.tsx` (remove "Default capacity / slot" input and +/- capacity buttons; show "1 seat"), `docs/SCHEDULE_SETTINGS.md`, `docs/GLOSSARY.md` (Seats row)
- Test: `api/src/routes/settings.test.ts`, `api/src/routes/slot-edit.test.ts`, `tests/integration/contract.test.ts`

- [ ] Step 1: Failing tests: `settings rejects defaultCapacityPerSlot 2` (expect 400 VALIDATION_ERROR); `slot PATCH capacity 2 is rejected`; `slot PATCH capacity 1 is accepted`; contract test with the same two cases against the local adapter.
- [ ] Step 2: Run `npx vitest run api/src/routes/settings.test.ts api/src/routes/slot-edit.test.ts tests/integration/contract.test.ts`, expect FAIL.
- [ ] Step 3: Implement. Validator becomes `int(v, 'Capacity per slot', 1, 1)` with the message from Global Constraints. Migration: `UPDATE interview_slots SET capacity = 1 WHERE capacity > 1 AND booked_count <= 1 AND start_utc > strftime('%Y-%m-%dT%H:%M:%fZ','now');` then `UPDATE system_settings SET value='1' WHERE key='defaultCapacityPerSlot';`. Slots with 2 bookings are left alone and reported in the docs page.
- [ ] Step 4: Re-run tests, expect PASS; `npm run typecheck`.
- [ ] Step 5: Commit "One seat per slot".

### Task 2: Holder name on booked slots

**Files:**

- Create: `shared/display-name.ts`, `tests/unit/display-name.test.ts`
- Modify: `api/src/routes/slots.ts` (`GET /`: left join CONFIRMED bookings + users; `toSlotDTO` gains `holderName`, `heldByMe` from `actor.id`), `src/types/domain.ts`, local adapters (slot listing), `src/features/booking/CandidateBookingPage.tsx` (FULL slot not mine shows "Booked by {holderName}"; `isMine` uses `slot.heldByMe || activeBooking?.slotId === slot.id`)
- Test: `api/src/routes/slots.test.ts`, `tests/integration/contract.test.ts`

- [ ] Step 1: Failing tests: `shortName('Tony Stark') === 'Tony S.'`, `shortName('  tony   van stark ') === 'tony S.'` (first word kept as stored, initial of the last word upper-cased), `shortName('Cher') === 'Cher'`, `shortName('') === 'Another candidate'`. `slot list exposes only short holder name`: a candidate GET `/api/slots?dateIst=` on a slot booked by "Tony Stark" returns `holderName: 'Tony S.'`, `heldByMe: false`, and the response JSON does not contain `'Stark'`, the holder's email, or the holder's user id. The holder sees `heldByMe: true`.
- [ ] Step 2: Run, expect FAIL.
- [ ] Step 3: Implement the signatures from Shared interfaces.
- [ ] Step 4: Run, expect PASS.
- [ ] Step 5: Commit "Show who holds a booked slot".

### Task 3: Peer swap requests (Worker)

**Files:**

- Modify: `api/src/routes/bookings.ts` (create with `kind`, `GET incoming`, `POST respond`, DTO fields, expiry; `closeBookingStmts` at ~line 245 also EXPIRES PENDING rows where `counterparty_booking_id = booking.id`), every other place that closes or moves a CONFIRMED booking (search `status: 'CANCELLED'`, `status: 'RESCHEDULED'` in `api/src/routes/*.ts`, `api/src/services/*.ts`) gets the same cleanup through one helper `closeOpenRequestsStmts(db, bookingId, now)` exported from `bookings.ts` (or a new `api/src/services/switch-requests.ts`), `api/src/services/system-emails.ts` (`swap.requested`, `swap.declined`), `api/src/services/notifications.ts` if templates are registered there, `api/src/middleware/rbac.ts` (`switch_requests.respond` for CANDIDATE, FOUNDER, CO_FOUNDER)
- Test: create `api/src/routes/slot-swaps.test.ts`

Create rules for kind SWAP: target slot has a CONFIRMED booking by someone else (else VALIDATION_ERROR "That slot has no one to swap with."). Both bookings CONFIRMED and both slots before `bookingDeadlineUtc` (else CUTOFF_PASSED). Store `counterpartyBookingId`. Queue `swap.requested` to the holder. Audit `switchRequests.create`.

Accept: actor must own the counterparty booking (else FORBIDDEN). Status PENDING and not expired. One `ddb.batch`: mark this request APPROVED (`reviewedBy` = actor); close both bookings RESCHEDULED with cancelReason "Slot swap"; insert two CONFIRMED bookings with the slots exchanged (`rescheduledFromId` = the old id, idempotency keys `swap_${id}_a` / `swap_${id}_b`, topic notes carried over); CANCEL the other open requests by either requester booking; EXPIRE other PENDING swaps pointing at either old booking. Map `BOOKING_NOT_CONFIRMED` / idempotency failures to CONFLICT "One of the bookings changed. Refresh and try again." After the batch, queue `booking.rescheduled` for both, release interviewers from both old bookings (`interviewerReleaseItems`) and `autoAssignInterviewer` both new bookings, then audit `switchRequests.swap`. Decline: status REJECTED, queue `swap.declined`, audit.

- [ ] Step 1: Failing tests in `slot-swaps.test.ts`, following `bookings.test.ts` setup: `ram requests swap with tony`; `swap to an open slot is refused`; `swap to own slot is refused`; `tony sees incoming request`; `ram cannot respond to his own request` (FORBIDDEN); `accept swaps the slots` (Ram's CONFIRMED booking is now in Tony's old slot and vice versa; both slots `bookedCount` 1, status FULL; old bookings RESCHEDULED); `decline marks rejected and emails ram`; `respond after cutoff fails`; `cancelling counterparty booking expires incoming swaps`; `accepting one swap expires the others`; `accepting closes the counterparty's own open request`; `second accept of the same request conflicts`.
- [ ] Step 2: Run `npx vitest run api/src/routes/slot-swaps.test.ts`, expect FAIL.
- [ ] Step 3: Implement per the rules above.
- [ ] Step 4: Run it, plus `npx vitest run api/src/routes` (everything still passes).
- [ ] Step 5: Commit "Candidates can swap slots with each other".

### Task 4: Admin approves into any free slot

**Files:**

- Modify: `api/src/routes/admin.ts` (`review`: optional `targetSlotId` overrides `entry.targetSlotId`; it must be a free OPEN interview slot in the future, else SLOT_FULL. Store the chosen slot in `targetSlotId`. Refuse kind SWAP with CONFLICT "Candidates settle swaps themselves." The list includes `kind` and short names)
- Test: `api/src/routes/slot-swaps.test.ts` (add) or the existing admin test file

- [ ] Step 1: Failing tests: `admin approves request into a different free slot`; `admin cannot approve into a full slot` (SLOT_FULL); `admin cannot review a swap`.
- [ ] Step 2: Run, expect FAIL. Step 3: implement. Step 4: run, expect PASS.
- [ ] Step 5: Commit "Admins can arrange any free slot".

### Task 5: Local adapter, contract, hooks

**Files:**

- Modify: `src/services/contract.ts`, `src/services/adapters/d1Adapter.ts`, `src/services/adapters/localCoreAdapter.ts`, `src/services/adapters/localDevAdapter.ts`, `src/hooks/useBookings.ts`, `src/hooks/useAdmin.ts` (review payload), `src/features/shared/format.ts` (`EXPIRED: 'Expired'`, `APPROVED` reads "Done" only for swaps; keep the existing words otherwise)
- Test: `tests/integration/contract.test.ts`, `tests/unit/d1-adapter.test.ts`

The local adapter mirrors Tasks 2–4 with the same errors and messages.

- [ ] Step 1: Failing contract tests mirroring the Task 3 / Task 4 names (local adapter); d1-adapter test that `respondToSwapRequest` POSTs to `/api/bookings/switch-requests/{id}/respond` and `listIncomingSwapRequests` GETs `/incoming`.
- [ ] Step 2: Run `npx vitest run tests/integration tests/unit/d1-adapter.test.ts`, expect FAIL. Step 3: implement. Step 4: run, expect PASS.
- [ ] Step 5: Commit "Swap requests in the local adapter and client".

### Task 6: Candidate and admin screens

**Files:**

- Modify: `src/features/booking/CandidateBookingPage.tsx` (on a FULL slot held by someone else, while the viewer has an active booking: **Request swap** button → modal "Ask {holderName} to swap" with a required note (3–300 chars) → `createSwitchRequest({kind:'SWAP'})`; success text "Swap request sent to {holderName}."; when the viewer already has an open request the button reads "Request pending" and is disabled), `src/features/candidate/CandidateDashboardPage.tsx` (incoming swap card: "{requesterShortName} wants to swap: your {currentSlot} for their {targetSlot}" with **Accept** / **Decline** and confirm dialog), `src/features/candidate/CandidateHistoryPage.tsx` (Slot switches tab: incoming list with the same actions; outgoing list shows kind: "Swap with Tony S." / "Admin request"; the form copy says an admin can arrange a different time), `src/features/admin/BookingsPage.tsx` (approve dialog with a "Move to" select of free slots, defaulting to the requested slot when it is free; swaps shown read-only, no buttons)
- Test: `tests/unit/` new `slot-swap-ui.test.tsx` (render booking page with local adapter: "Booked by" text, Request swap opens modal), `e2e/full/04-candidate-booking.spec.ts` (new test: second candidate requests swap with Asha, Asha accepts from home, both slots swapped)

- [ ] Step 1: Failing unit tests. Step 2: run, expect FAIL. Step 3: implement. Step 4: run `npm test`, expect PASS.
- [ ] Step 5: Add the e2e test (run it only if the full e2e stack is available; otherwise report it as not run).
- [ ] Step 6: Commit "Swap and slot-change screens".

### Task 7: Docs and privacy

**Files:**

- Create: `docs/SLOT_SWAPS.md` (what candidates see, the swap flow, admin requests, rules and edge cases from the spec, one-seat rule and the 0013 migration note, API routes, emails)
- Modify: `src/features/legal/documents.tsx:368` → "Candidates do not see other candidates' information, except the first name and last initial of whoever holds a booked slot, so they can ask to swap.", plus the matching assertion in `tests/unit/legal.test.tsx` if it checks this text; `docs/GLOSSARY.md` (Swap request, Expired, Switch request now covers admin requests), `docs/RBAC_MATRIX.md` (`switch_requests.respond`), `docs/API_CONTRACT.md` (new routes)

- [ ] Step 1: Write docs. Step 2: `npm test -- tests/unit/legal.test.tsx` passes. Step 3: Commit "Document slot swaps".
