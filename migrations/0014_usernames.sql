-- Candidate usernames (docs/USERNAMES.md): the one name other candidates see, shown as @username.
-- Nullable: existing accounts choose one on their next sign-in; staff never have to.
-- username_changed_at is set by a change, not by the first choice (at most one change per 30 days).
ALTER TABLE users ADD COLUMN username TEXT;
ALTER TABLE users ADD COLUMN username_changed_at TEXT;

-- Unique regardless of case (Tony_Dev and tony_dev are the same); the casing typed is what is stored.
-- This index is the real guard: two people choosing the same name at once cannot both succeed.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON users(username COLLATE NOCASE) WHERE username IS NOT NULL;
