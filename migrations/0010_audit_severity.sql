-- Migration 0010: importance tag on audit entries, plus indexes for the audit filters and the daily
-- retention cleanup (docs/RUNBOOK.md "Audit log and data retention").
--
-- audit_logs.severity: CRITICAL | HIGH | MEDIUM. The Worker stamps it from the action name
-- (shared/audit-severity.ts, the one place the mapping lives). ADD COLUMN only, no table rebuild;
-- SQLite accepts a CHECK on ADD COLUMN with a constant DEFAULT, which fills existing rows with
-- 'HIGH'. The two UPDATEs below backfill the other levels with the same lists as
-- shared/audit-severity.ts (api/src/db/audit-severity.test.ts fails if they drift apart).
-- Actions not listed stay HIGH, as unknown actions do in the code.
--
-- Not idempotent (SQLite has no ADD COLUMN IF NOT EXISTS); wrangler records applied migrations in
-- d1_migrations so it runs once per database.

ALTER TABLE audit_logs ADD COLUMN severity TEXT NOT NULL DEFAULT 'HIGH'
  CHECK (severity IN ('CRITICAL', 'HIGH', 'MEDIUM'));

UPDATE audit_logs SET severity = 'CRITICAL' WHERE action IN (
  'notifications.retry', 'ownership.transfer', 'reports.export', 'settings.update', 'slots.generateSaturday',
  'slots.update', 'user.founder_bootstrap', 'users.revokeInvite', 'users.updateDetails', 'users.updateRole',
  'users.updateStatus'
);

UPDATE audit_logs SET severity = 'MEDIUM' WHERE action IN (
  'auth.login', 'auth.logout', 'profile.timezoneAuto', 'retention.cleanup'
);

-- GET /api/users/audit?severity=...: newest first within the chosen levels.
CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_logs(severity, timestamp_utc);
-- GET /api/users/audit?actorId=...: one person's actions, newest first.
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_logs(actor_id, timestamp_utc);
