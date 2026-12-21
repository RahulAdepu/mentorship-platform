# Architecture Documentation

## Overview

```
Browser ──▶ Vercel (static SPA from dist/)
              │  rewrites /api/*, /auth/*, /health  (same origin, see vercel.json)
              ▼
            Cloudflare Worker (Hono, api/src/index.ts) ──▶ Cloudflare D1 (SQLite)
              │  cron */5 * * * *  → notification queue
              ▼
            Resend (email from noreply@mail.arvostra.com)
```

- **Frontend:** React 18 + TypeScript + Vite + Tailwind/shadcn, TanStack Query for data fetching. Hosted on Vercel at `https://mentorship-platform-gilt.vercel.app`. Uses `HashRouter`.
- **API:** Cloudflare Worker (`api/src/`), Hono routes under `/health`, `/auth` and `/api/*`, Drizzle ORM over D1. Staging Worker: `https://mentorship-api-staging.adepurahul04.workers.dev`.
- **Same origin:** `vercel.json` rewrites `/api/*`, `/auth/*` and `/health` to the Worker, so the browser only talks to the Vercel origin and the `SameSite=Lax` HttpOnly session cookie works. The frontend is built with `VITE_API_MODE=d1` and no `VITE_API_URL` (an absolute `http(s)` URL is accepted but would make the cookie cross-site; anything else is ignored and the app falls back to same-origin). Locally, `vite.e2e.config.ts` proxies the same paths to a local Worker.
- **Database:** Cloudflare D1. Schema in `api/src/db/schema.ts`; SQL migrations in `migrations/`, applied with `wrangler d1 migrations apply`.
- **Email:** Resend, sender `Mentorship Platform <noreply@mail.arvostra.com>` (domain verified in Resend, DNS on Cloudflare). Set via `EMAIL_FROM` in `wrangler.toml`. In development/test, `EMAIL_API_URL` can point at the local test inbox (`e2e/full/mail-sink.mjs`) instead; it is ignored in staging and production.

## Layer Separation

1. **Presentation (`src/components/`, `src/features/`, `src/app/`):** Role-based portals, responsive shell, accessible UI primitives, explicit loading/empty/error/success states.
2. **Client Utilities (`src/lib/`):** Validators, UTC ↔ IST + browser IANA timezone formatting, RBAC UX helpers (never authoritative), ICS/CSV generators.
3. **API Boundary (`src/services/`):** A single typed `ApiAdapter` (`contract.ts`) chosen by `VITE_API_MODE`:
   - `d1Adapter.ts` (`d1`): `fetch` with `credentials: 'include'` to the Worker.
   - `localDevAdapter.ts` on top of `localCoreAdapter.ts` (`local`, the default): an in-browser, in-memory demo backend, clearly flagged in the UI. Used by the web unit tests, `e2e/smoke.spec.ts` and the login page's dev OTP preview.
4. **Worker (`api/src/`):** middleware (request id, security headers, CORS/CSRF, rate limits, auth) → route handlers in `api/src/routes/` → Drizzle/D1. Authorization is enforced server-side (`api/src/middleware/rbac.ts`); the frontend's RBAC is only for UX.

`localDevAdapter.ts` follows the same rules as the Worker; `tests/integration/contract.test.ts` covers it. Worker behaviour is covered by `api/src/**/*.test.ts`, `api-e2e/` and `e2e/full/`.

## Notification Delivery

Business actions only add rows to `notifications`. The Worker's cron trigger (`*/5 * * * *`, `api/src/scheduled.ts`) delivers due rows through Resend, up to 50 per run; admins can also press **Deliver now** under Tech Ops. Failures retry after 5, 15 and 60 minutes; after the 4th failed attempt a row becomes `DEAD_LETTER`, and admins can requeue it. Delivery is at-least-once. Login codes are sent immediately, not through the queue.

Booking emails (`api/src/services/booking-email.ts`) are rendered at send time from the booking they point at, so they always show the booked time in IST and the recipient's own time zone, plus an `APP_URL` link. Each cron run first queues reminders (`api/src/services/reminders.ts`) for CONFIRMED bookings starting within `reminderLeadMinutes` (setting, default 120, 0 = off), then delivers the queue. The event key `booking.reminder:<bookingId>:<start_utc>:<recipient>` makes each reminder unique, and a reminder is skipped at send time if the booking was cancelled, moved or reassigned. Bookings made less than lead + 30 minutes before the start get no reminder.

## Assumptions & Explicit Constraints

- **Auth:** Email OTP (6-digit code, peppered hash, 10-min TTL, limited attempts) and Google OIDC. Sessions are HttpOnly cookies; only token hashes are stored.
- **Candidate Signup:** Default `INVITE_ONLY` (configurable in settings).
- **Concurrency:** D1 constraints and triggers (see `migrations/`) enforce slot capacity, booking uniqueness and slot counters; writes use idempotency keys.
- **Security:** No secrets in the frontend bundle; role-scoped DTOs keep private interviewer notes away from candidates; CSV exports neutralise formula prefixes.

## Failure Scenarios

| Dependency     | Risk                                     | Strategy                                                                      |
| :------------- | :--------------------------------------- | :---------------------------------------------------------------------------- |
| Worker / D1    | Free-tier limits, outage                 | Rate limits, D1 Time Travel restore (see RUNBOOK.md)                          |
| Resend         | Daily quota exceeded, transient failure  | Persistent `notifications` queue, retry backoff, `DEAD_LETTER` + manual retry |
| Vercel rewrite | Misconfigured `VITE_API_URL` or rewrites | Invalid `VITE_API_URL` falls back to same origin; non-JSON shows HTTP status  |
| Timezones/DST  | US/EU DST changes vs fixed IST           | Store UTC ISO-8601 + `dateIst`; format with `Intl.DateTimeFormat`             |
