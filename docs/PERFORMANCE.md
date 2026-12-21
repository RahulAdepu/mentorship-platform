# API performance

How fast the Worker answers and how much D1 work each request costs, measured on a realistically
seeded local D1, before and after the December 2026 performance pass. The free tier is the target:
Workers free CPU limit and D1 free reads (5 M rows read / day, 100 k rows written / day).

## How to rerun

```powershell
# From R:\Website\mentorship-platform (PowerShell). Uses ports 8795 (Worker) and 8796 (mail sink).
node api-e2e/perf/measure.mjs --runs 30            # prints the table, raw JSON to %TEMP%\perf-results.json
node api-e2e/perf/measure.mjs --runs 30 --keep-db  # keep %TEMP%\perf-d1 for EXPLAIN QUERY PLAN
```

The script ([api-e2e/perf/measure.mjs](../api-e2e/perf/measure.mjs)):

1. Creates a fresh local D1 in `%TEMP%\perf-d1` (never remote), applies every migration and seeds
   deterministic data: 30 staff, 301 candidates, 8 Saturdays (4 past, 4 upcoming) of 8 interview
   slots + a break, 540 bookings (held, no-show, cancelled, rescheduled, 200 upcoming confirmed),
   231 scorecards, 120 waitlist entries, 80 switch requests, 40 demos with 5–10 attendees,
   30 change requests, 2 000 notifications (incl. pending CALENDAR rows) and 3 000 audit entries.
2. Starts the mail sink and `wrangler dev --local --var DB_STATS:1`.
3. Per endpoint: 2 warm-up requests, `--runs` timed requests, then one request with the header
   `x-db-stats: 1`. That one request is counted by a debug-only wrapper around the D1 binding
   ([api/src/lib/db-stats.ts](../api/src/lib/db-stats.ts)), which reports in response headers:
   statements sent, round trips (a batch is one), `meta.rows_read` and `meta.rows_written`.
   The wrapper only exists when `DB_STATS=1` **and** `APP_ENV` is `development`/`test`, and only for
   requests carrying the header, so timed runs and every deployed environment are unaffected.
   (Drizzle reads through `raw()`, which has no meta; in stats mode a SELECT is re-run with `all()`
   to read its meta, which is why stats requests are never timed.)
4. Fires the cron through `/__scheduled`: once with ~100 queued e-mails (a batch of 50 is
   delivered), then drains, then 10 idle runs. Cron numbers come from a `db_stats` log line.

Latency is local `wrangler dev` (workerd + local SQLite): every D1 round trip is ~0.5–1 ms here but
several ms against real D1, so **round trips and rows read are the numbers that carry over to
production**; the milliseconds show relative cost.

## Before / after

30 timed runs each. Before = commit `e77c53a` plus only the measurement wrapper; after = this pass.
Rows read count every row SQLite touches (table rows, index entries, json_each rows).

| Endpoint                                    | median ms (before → after) |       p95 ms | D1 statements |  round trips |       rows read |
| ------------------------------------------- | -------------------------: | -----------: | ------------: | -----------: | --------------: |
| GET /auth/session                           |                  8.1 → 6.9 |  15.3 → 10.3 |         2 → 1 |        2 → 1 |           2 → 2 |
| GET /api/settings                           |                  8.4 → 6.0 |   11.2 → 7.6 |         3 → 1 |        3 → 1 |           3 → 2 |
| GET /api/slots                              |                  9.4 → 8.1 |  11.2 → 10.3 |         3 → 2 |        3 → 2 |         74 → 74 |
| GET /api/slots?dateIst                      |                  8.5 → 7.4 |   10.7 → 9.1 |         3 → 2 |        3 → 2 |         21 → 21 |
| GET /api/bookings/mine                      |                  8.4 → 7.6 |  10.2 → 10.4 |         3 → 2 |        3 → 2 |         12 → 12 |
| GET /api/bookings/results                   |                  8.1 → 7.0 |   10.3 → 8.8 |         3 → 2 |        3 → 2 |           6 → 6 |
| GET /api/bookings/waitlist                  |                  8.2 → 7.6 |  10.0 → 10.3 |         3 → 2 |        3 → 2 |         123 → 3 |
| GET /api/bookings/switch-requests           |                  8.5 → 7.4 |   10.8 → 8.9 |         3 → 2 |        3 → 2 |          86 → 6 |
| GET /api/bookings (admin, all 540)          |                18.0 → 17.9 |  23.3 → 22.2 |         3 → 2 |        3 → 2 |   2 662 → 2 122 |
| GET /api/bookings?dateIst (admin)           |                  9.8 → 8.4 |  11.5 → 10.9 |         3 → 2 |        3 → 2 |       267 → 267 |
| GET /api/admin/waitlists                    |                  9.4 → 8.0 |  10.8 → 10.0 |         3 → 2 |        3 → 2 |       442 → 322 |
| GET /api/admin/switch-requests              |                  9.4 → 8.2 |  13.4 → 10.7 |         3 → 2 |        3 → 2 |       482 → 402 |
| GET /api/evaluations (admin)                |                14.0 → 11.9 |  25.4 → 14.3 |         3 → 2 |        3 → 2 |   1 388 → 1 157 |
| GET /api/evaluations (interviewer)          |                  8.3 → 7.1 |  11.5 → 11.1 |         3 → 2 |        3 → 2 |        273 → 50 |
| GET /api/evaluations/assigned (interviewer) |                  8.7 → 7.5 |  11.3 → 10.1 |         3 → 2 |        3 → 2 |         76 → 76 |
| **GET /api/ops/demos (admin)**              |            **304.7 → 9.2** | 359.4 → 11.2 |   **305 → 3** |  **305 → 3** |       424 → 172 |
| **GET /api/ops/demos (interviewer)**        |            **172.8 → 8.4** | 246.6 → 11.5 |   **175 → 3** |  **175 → 3** |       294 → 242 |
| GET /api/ops/change-requests                |                  9.1 → 7.0 |  12.4 → 10.4 |         3 → 2 |        3 → 2 |        107 → 77 |
| GET /api/users                              |                 10.4 → 9.0 |  23.3 → 10.3 |         3 → 2 |        3 → 2 |       664 → 333 |
| **GET /api/users/audit**                    |                 12.5 → 8.5 |  14.4 → 10.8 |         3 → 2 |        3 → 2 | **6 002 → 202** |
| GET /api/me/profile                         |                  9.0 → 7.6 |  11.1 → 10.0 |         4 → 3 |        4 → 3 |           3 → 3 |
| **GET /api/notifications**                  |                 12.1 → 8.1 |   16.1 → 9.6 |         3 → 2 |        3 → 2 | **4 002 → 202** |
| POST /api/notifications/process (idle)      |                  8.3 → 8.0 |   9.9 → 11.9 |         3 → 2 |        3 → 2 |         206 → 5 |
| POST /api/reports (8-week range)            |                16.4 → 14.7 |  25.0 → 18.8 |         5 → 4 |        5 → 4 | 3 691 → 4 427 ¹ |
| POST /api/reports/export (bookings)         |                21.8 → 18.9 |  26.2 → 20.5 |         6 → 5 |        6 → 5 | 3 691 → 4 427 ¹ |
| **POST /api/bookings (create)**             |            **24.6 → 12.0** |  34.4 → 17.2 |       14 → 11 |   **13 → 3** |         34 → 13 |
| **DELETE /api/bookings/:id (cancel)**       |            **21.7 → 11.3** |  37.7 → 14.1 |        12 → 9 |   **11 → 4** |         95 → 17 |
| cron, delivering 50 queued e-mails ²        |                  550 → 250 |            – |     154 → 104 | **154 → 55** |       900 → 543 |
| **cron, idle (every 5 min)** ²              |                    10 → 10 |      12 → 17 |         4 → 3 |        4 → 3 |     **337 → 4** |

¹ Reports now drive the scorecard query from the slots in the requested range. Over the seed's
whole 8-week history that reads a little more (it visits cancelled bookings too), but it no longer
scans **every scorecard ever written** for any range, so a one-week report stays cheap as the
history grows (before: `SCAN e` regardless of range; after: `SEARCH s USING INDEX idx_slots_date`).

² Cron timings come from the instrumented run itself (stats overhead included), single run for
the delivery row.

Rows written per booking went from 21 → 27 (create) and 18 → 23 (cancel): the new indexes are
maintained on every insert/update. At ~100 bookings a week that is far below the free 100 k/day.

**Daily read budget (free tier: 5 M rows read/day).** The idle cron alone dropped from ~97 k rows
read/day (337 × 288 runs, and growing with every pending CALENDAR row) to ~1.2 k. The admin pages
that read the audit log and the notification queue no longer read the whole table.

### Worker bundle

`npx wrangler deploy --dry-run --outdir <temp>`: **1 214.5 KiB / 216.6 KiB gzip** (before:
1 210.6 / 214.2). The free-plan limit is 3 MB compressed, so there is plenty of room. The largest
part by far is **zod v4** (~800 KB of source, pulled in by `shared/profile.ts` for profile
validation); `hono` (~85 KB) and `drizzle-orm` (~250 KB incl. its unused pg-core helpers) follow.
Switching profile validation to `zod/mini` would cut the bundle and startup parse time noticeably;
not done here because that code belongs to the profile feature.

## What changed

- **No per-request `PRAGMA foreign_keys = ON`.** D1 enforces foreign keys on every query by default
  (checked on the local engine: `PRAGMA foreign_keys` returns 1 and a violating insert fails — see
  `api-e2e/perf.e2e.test.ts`). The exec was a wasted round trip on every request and cron run.
- **Demos N+1** (`GET /api/ops/demos`): one query per attendee per demo → one `IN (json_each(?))`
  lookup for the whole page; the interviewer filter ("present or attend") moved into SQL. Creating a
  demo validates all attendees in one query.
- **Batched booking writes**: create/cancel/reschedule read everything they check in one batch (or
  in parallel) and write booking + waitlist/switch-request updates + notifications + audit entry +
  read-back in **one atomic D1 batch** (notifications and audit now commit or roll back with the
  booking). The candidate's e-mail comes from the session instead of a lookup.
- **Notification queue**: `enqueueNotifications` inserts in one batch (falls back to row-by-row if
  the batch fails); delivery claims all due rows in one batch and loads booking details for all of
  them in one query (rows still get their final status one by one, right after each send; a run
  that would outlive its 10-minute lease hands unsent rows back).
- **Settings cache**: `GET /api/settings` is served from a 30 s in-isolate cache keyed by the D1
  binding; `PATCH /api/settings` refreshes it in the same isolate immediately. Other isolates may
  serve the previous values for up to 30 s. All write paths (booking, cancel, slot generation …)
  still read settings fresh.
- **Pagination** (optional, backward compatible): `limit` (1–1000) and `cursor` on
  `GET /api/bookings` (default 1000 — the admin pages load everything and filter client-side),
  `GET /api/admin/waitlists`, `GET /api/admin/switch-requests`, `GET /api/evaluations`,
  `GET /api/ops/demos` (default 500). `data` is still the array; the envelope gains `nextCursor`
  (null on the last page). Cursors are keyset positions (sort key + id tie-break), so pages are
  index range scans and never skip or repeat rows. Bad `limit`/`cursor` → 400 `VALIDATION_ERROR`.
- **Indexes** — `migrations/0007_query_indexes.sql` (`CREATE INDEX IF NOT EXISTS` only), each
  checked with `EXPLAIN QUERY PLAN` on the seeded database: audit log by time, notifications by
  time and by (channel, status, next_retry_at) for the queue, users by created_at, bookings /
  evaluations / switch requests / demos / change requests in list order, evaluations by
  interviewer, waitlists by candidate and in admin order, switch requests by requester, by booking
  (pending check) and by target slot, waitlists by preferred slot (slot regeneration).

## Known remaining costs / follow-ups

- `GET /api/bookings` (admin) returns every booking: ~2 100 rows read for 540 bookings (four
  lookups per row). The default page is 1000 rows, so the admin pages will need to filter by date
  or follow `nextCursor` once there are more than 1000 bookings.
- `GET /api/slots` without `dateIst` returns every non-cancelled slot ever generated (past ones
  too); it grows by ~10 rows a week.
- Delivering e-mail costs two statements per message (claim batch aside): the final status update
  stays per message on purpose, so a crash never re-sends mail that already went out.
