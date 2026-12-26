-- Migration 0012: merge two accounts that belong to the same person (docs/ACCOUNT_MERGE.md).
--
-- users.merged_into_id / users.merged_at: the duplicate account is never deleted (bookings, sessions and
-- audit history still point at it). It is retired instead: status SUSPENDED, email replaced by a
-- tombstone (merged+<id>@invalid.local) so the real address is free, and merged_into_id set to the
-- account it was merged into. Lists, counts and search skip rows with merged_into_id set unless the
-- admin asks to see them. ADD COLUMN only: users is referenced by many foreign keys, so it is never
-- rebuilt (which also means the status CHECK cannot gain a MERGED value; SUSPENDED + merged_into_id
-- is the merged state). A REFERENCES column added this way must default to NULL, which it does.
--
-- user_email_aliases: the duplicate's old address, kept as a second sign-in address of the account it
-- was merged into (OTP and Google sign-in with it land on that account). An address is unique across
-- users.email and the aliases, case-insensitively: the triggers below refuse an alias that is some
-- account's email and an account email that is an alias (EMAIL_IS_ALIAS; the API checks first and
-- answers 409 with a readable message).
--
-- account_merges: one row per merge, inserted first in the merge's single D1 batch. Its insert is the
-- optimistic-concurrency guard (it fails, and rolls the whole batch back, when either account changed
-- since the preview or was already merged), and UNIQUE(remove_id) makes "merged away twice" impossible.
-- It also keeps the merge's summary for manual recovery (there is no automatic undo).
--
-- Not idempotent for the two ADD COLUMNs (SQLite has no ADD COLUMN IF NOT EXISTS); wrangler records
-- applied migrations in d1_migrations so it runs once per database. Everything else uses IF NOT EXISTS.

ALTER TABLE users ADD COLUMN merged_into_id TEXT REFERENCES users(id);
ALTER TABLE users ADD COLUMN merged_at TEXT;

CREATE INDEX IF NOT EXISTS idx_users_merged_into ON users(merged_into_id) WHERE merged_into_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS user_email_aliases (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  user_id TEXT NOT NULL REFERENCES users(id),
  -- The merged-away account the address came from (history only).
  source_user_id TEXT REFERENCES users(id),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_email_aliases_user ON user_email_aliases(user_id);

CREATE TABLE IF NOT EXISTS account_merges (
  id TEXT PRIMARY KEY,
  keep_id TEXT NOT NULL REFERENCES users(id),
  remove_id TEXT NOT NULL REFERENCES users(id),
  actor_id TEXT NOT NULL,
  removed_email TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(summary)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_merges_remove ON account_merges(remove_id);
CREATE INDEX IF NOT EXISTS idx_account_merges_keep ON account_merges(keep_id);

-- An alias may not be any account's email (users.email is COLLATE NOCASE, so this compares case-insensitively).
CREATE TRIGGER IF NOT EXISTS trg_email_alias_insert_unique
BEFORE INSERT ON user_email_aliases
WHEN EXISTS (SELECT 1 FROM users WHERE email = NEW.email)
BEGIN
  SELECT RAISE(ABORT, 'EMAIL_IS_ALIAS');
END;

CREATE TRIGGER IF NOT EXISTS trg_email_alias_update_unique
BEFORE UPDATE OF email ON user_email_aliases
WHEN EXISTS (SELECT 1 FROM users WHERE email = NEW.email)
BEGIN
  SELECT RAISE(ABORT, 'EMAIL_IS_ALIAS');
END;

-- An account email may not be an alias of another account.
CREATE TRIGGER IF NOT EXISTS trg_users_email_insert_not_alias
BEFORE INSERT ON users
WHEN EXISTS (SELECT 1 FROM user_email_aliases WHERE email = NEW.email)
BEGIN
  SELECT RAISE(ABORT, 'EMAIL_IS_ALIAS');
END;

CREATE TRIGGER IF NOT EXISTS trg_users_email_update_not_alias
BEFORE UPDATE OF email ON users
WHEN NEW.email <> OLD.email AND EXISTS (SELECT 1 FROM user_email_aliases WHERE email = NEW.email)
BEGIN
  SELECT RAISE(ABORT, 'EMAIL_IS_ALIAS');
END;
