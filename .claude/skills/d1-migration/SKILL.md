---
name: d1-migration
description: Write, test and apply a Cloudflare D1 schema migration for the mentorship platform safely - numbering, rules that keep existing data intact (no table rebuilds of referenced tables, slot counters owned by triggers), testing on a populated local D1, applying to dev and staging, and documenting it. Use when adding or changing tables, columns, indexes, triggers or constraints in migrations/ or api/src/db/schema.ts.
---

# D1 migrations

SQL files in `migrations/`, named `NNNN_snake_case_description.sql` with the next free 4-digit number (list the folder first; another branch may already use the next number). Wrangler applies them in order and records them in the `d1_migrations` table. Never edit or renumber a migration that has been applied anywhere; add a new one. Keep `api/src/db/schema.ts` (Drizzle) in step with the SQL.

## Rules

1. **No table rebuilds of referenced tables.** The SQLite "create new table, copy, drop, rename" pattern fails, and rolls back, once real rows are referenced by foreign keys (staging has imported data). Use `ALTER TABLE ... ADD COLUMN`, new tables, `CREATE INDEX` and triggers. If a constraint truly needs a rebuild, stop and discuss it first.
2. **Triggers own slot counters.** `interview_slots.booked_count` and slot status are maintained by triggers (`0004_slot_counter_triggers.sql`, capacity guard in `0002`). Never update them from app code or from a migration's data fix; change booking rows and let the triggers count. Triggers raise `SLOT_FULL` / `BOOKING_NOT_CONFIRMED`, which the API maps to 409.
3. **Idempotent where possible:** `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `CREATE TRIGGER IF NOT EXISTS`.
4. Foreign keys are enforced. New `NOT NULL` columns need a `DEFAULT`.
5. Put a header comment saying what the migration does and why (see existing files).

## Test on a populated local D1

A fresh database hides rebuild and FK problems, so test with data in it:

1. Build a local database with the previous migrations and data, e.g. run the stack (`run-local-stack` skill: `node e2e/full/start-worker.mjs` migrates `%TEMP%\ui-e2e-d1`), or `npm run test:e2e:full` with `E2E_PERSIST_DIR` set to a folder of your own so the story's users, slots and bookings stay in it. Note the starter wipes that folder on each run, so stop it after the data exists.
2. Apply your new migration to that populated copy:
   ```bash
   npx wrangler d1 migrations apply mentorship-dev --env dev --local --persist-to <that dir>
   ```
3. Check data and counters survived, e.g.
   ```bash
   npx wrangler d1 execute mentorship-dev --env dev --local --persist-to <that dir> --command "SELECT id, booked_count FROM interview_slots LIMIT 5;"
   ```
4. Run `npm test`, `npm run test:e2e:full` and `powershell -ExecutionPolicy Bypass -File api-e2e/run.ps1` (both start from an empty local D1 and apply all migrations). Windows: PowerShell in `R:\Website\mentorship-platform`, uppercase `R`. Node >= 22.

## Apply

```bash
# dev (remote)
npx wrangler d1 migrations apply mentorship-dev --env dev --remote
# staging - also done automatically by .github/workflows/deploy-staging.yml on push to main
npx wrangler d1 migrations list mentorship-staging --env staging --remote
npx wrangler d1 migrations apply mentorship-staging --env staging --remote
```

Before risky staging changes take a backup: `npx wrangler d1 export mentorship-staging --env staging --remote --output backup.sql` (Time Travel restore is in `docs/RUNBOOK.md`).

**Production** (`mentorship-prod`, top-level config, no `--env`) is deployed (not serving yet; treat it as live): apply migrations there only with the owner's explicit approval, after they pass on staging, and export a backup first.

## Document

- `docs/DATA_MODEL.md`: new tables/columns/constraints.
- `docs/API_CONTRACT.md` if responses change.
- Note manual steps or data backfills in `docs/RUNBOOK.md` or the commit message.
