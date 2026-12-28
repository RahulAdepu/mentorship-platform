# Data Migration: Google Sheets → Cloudflare D1

## Prerequisites

1. **Node.js 18+** and **npm** installed
2. **Google Cloud service account** with read access to the source spreadsheet:
   - Create a service account in [Google Cloud Console](https://console.cloud.google.com/iam-admin/serviceaccounts)
   - Enable the Google Sheets API
   - Download the JSON key file
   - Share the source spreadsheet with the service account email (Viewer)
3. **Wrangler CLI**: `npm install -g wrangler`
4. Install migration dependency: `npm install googleapis`

## Steps

### 1. Generate the SQL file

```bash
npx tsx scripts/migrate-sheets-to-d1.ts \
  --credentials path/to/service-account.json \
  --spreadsheet-id YOUR_SPREADSHEET_ID \
  --output scripts/migration.sql
```

Add `--dry-run` to preview without writing the file.

### 2. Review the validation report

The script prints a table of rows read vs inserted per table, plus any rejected rows with reasons (missing IDs, invalid emails, malformed dates, duplicates).

### 3. Apply to local/staging D1

```bash
# Local (miniflare)
wrangler d1 execute mentorship-dev --local --file=scripts/migration.sql

# Staging
wrangler d1 execute mentorship-staging --file=scripts/migration.sql
```

### 4. Verify

```bash
# Check row counts
wrangler d1 execute mentorship-dev --command "SELECT 'users' as t, count(*) as n FROM users UNION ALL SELECT 'bookings', count(*) FROM bookings UNION ALL SELECT 'slots', count(*) FROM interview_slots;"
```

### 5. Apply to production

```bash
wrangler d1 execute mentorship-prod --file=scripts/migration.sql
```

## What gets migrated

| Sheet Tab            | D1 Table                            | Notes                                 |
| -------------------- | ----------------------------------- | ------------------------------------- |
| users                | users                               | Email normalized to lowercase         |
| interview_slots      | interview_slots + slot_interviewers | JSON column split into junction table |
| bookings             | bookings                            |                                       |
| evaluations          | evaluations                         |                                       |
| waitlists            | waitlists                           |                                       |
| slot_switch_requests | slot_switch_requests                |                                       |
| change_requests      | change_requests                     |                                       |
| technical_demos      | technical_demos                     |                                       |
| notifications        | notifications                       |                                       |
| audit_logs           | audit_logs                          |                                       |
| system_settings      | system_settings                     | Uses INSERT OR REPLACE                |

Slot seats are not copied from the sheet: an interview slot gets 1 seat and a break 0, because interviews are
one-to-one ([Schedule settings › Seats per slot](SCHEDULE_SETTINGS.md#seats-per-slot)). A slot whose imported bookings
already hold more seats (an old two-seat slot) gets exactly that many, so the import is not rejected and no free seat
is left.

## What is skipped

| Sheet Tab       | Reason                                      |
| --------------- | ------------------------------------------- |
| sessions        | Users re-authenticate after migration       |
| auth_challenges | Ephemeral OTP data                          |
| candidates      | Extension table with no D1 equivalent or UI |
| interviewers    | Extension table with no D1 equivalent or UI |

## Safety

- The script is **read-only** against the source spreadsheet — it never modifies or deletes data.
- Uses `INSERT OR IGNORE` (or `INSERT OR REPLACE` for settings) so it is **idempotent** — safe to re-run.
- Foreign keys are disabled during bulk insert and re-enabled after, with `PRAGMA foreign_key_check` to verify integrity.
- Column names are mapped from camelCase (Sheets) to snake_case (D1).
- Boolean strings (`TRUE`/`FALSE`) are converted to integers (`1`/`0`).
- Empty strings are normalized to `NULL` for nullable columns.
