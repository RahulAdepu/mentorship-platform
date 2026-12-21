-- Migration 0008: My Profile keeps details only - the resume link is gone (owner decision).
--
-- user_profiles is not referenced by any foreign key (it references users, with ON DELETE
-- CASCADE), and resume_url has no index, trigger, CHECK or view depending on it, so a plain
-- ALTER TABLE ... DROP COLUMN (SQLite >= 3.35, supported by D1) works on a populated database
-- without a table rebuild. Stored resume links are discarded by design.
--
-- Not idempotent (SQLite has no DROP COLUMN IF EXISTS); wrangler records applied migrations in
-- d1_migrations so it runs once per database.

ALTER TABLE user_profiles DROP COLUMN resume_url;

-- Admin Users page: counts per role/status and filtered, sorted pages (GET /api/users/search).
CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
