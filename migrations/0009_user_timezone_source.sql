-- Migration 0009: remember where users.timezone came from, so the app can correct the default.
--
-- Every account starts on Asia/Kolkata (column DEFAULT, invites, self sign-up, founder bootstrap), and
-- nothing ever replaced it, so people outside India got emails and screens in IST "local" time. Now:
--   'default' - never chosen (the Asia/Kolkata default); the app replaces it with the browser's zone
--   'auto'    - set from the browser on sign-in (updated again if the browser's zone changes)
--   'manual'  - picked in My Profile; never overwritten automatically
--
-- ADD COLUMN only (no table rebuild: users is referenced by many foreign keys). The NOT NULL DEFAULT
-- fills existing rows with 'default'. Backfill: the app has always invited and signed people up on
-- Asia/Kolkata, so a stored zone other than India was picked by the person in My Profile; those rows
-- become 'manual', which keeps a deliberate choice from being replaced by a browser zone.
-- New invites stay 'default' even when the API is given a zone: that is a guess about the invitee.
--
-- Not idempotent (SQLite has no ADD COLUMN IF NOT EXISTS); wrangler records applied migrations in
-- d1_migrations so it runs once per database.

ALTER TABLE users ADD COLUMN timezone_source TEXT NOT NULL DEFAULT 'default'
  CHECK (timezone_source IN ('default', 'auto', 'manual'));

UPDATE users SET timezone_source = 'manual' WHERE timezone NOT IN ('Asia/Kolkata', 'Asia/Calcutta');
