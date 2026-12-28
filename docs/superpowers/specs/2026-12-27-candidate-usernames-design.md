# Candidate usernames — design

Date: 2026-12-27 · Status: approved by the product owner in conversation. Builds on
`2026-12-27-candidate-slot-swaps-design.md`.

## Intent

Candidates see each other only by a unique username each person chooses. This replaces "Tony S." on booked slots and
in swap requests. Real names are never shown to other candidates. Each person picks the name they show, and the name
can't be confused with anyone else's.

## Rules (approved defaults)

- **Format:** 3–20 characters, letters, digits and `_` only. It must start with a letter. Uniqueness is
  case-insensitive (`Tony_Dev` and `tony_dev` count as the same); the user's casing is stored and shown as typed.
  Shown as `@tony_dev`.
- **Reserved:** admin, administrator, support, staff, founder, cofounder, co_founder, interviewer, mentor, system,
  root, null, undefined, me, you, anonymous, another_candidate, and anything that starts with `admin` or `support`.
  Kept in one shared list.
- **When:** every **candidate** must choose one. That happens right after sign-up, or on the first sign-in after this
  ships for existing candidates. Until they have one, the candidate portal shows only the "Choose your username"
  screen (sign-out still works). Staff are not required to have one.
- **Enforced on the server:** creating a booking, rescheduling, waitlist join and creating a switch request without a
  username → `USERNAME_REQUIRED` (HTTP 409) "Choose a username before booking."
- **Changing it:** from My profile, at most once every 30 days (`username_changed_at`). Trying sooner →
  `CONFLICT` "You can change your username again on {date}." (date in IST, e.g. "Jan 26, 2027"). Setting it the first
  time doesn't count as a change.
- **Display to candidates:** `holderName` and the swap names (`counterpartyName`, `requesterShortName`) become
  `@username`. When the holder has no username yet, they show `Booked`. The field names in the API stay the same.
- **Staff screens** keep real names. The admin users list gains a Username column.
- **Account merge:** the primary account's username survives. If the primary has none and the merged-away account has
  one, the primary takes it.
- **Privacy policy:** candidates see each other's chosen username (not real names), plus, for the person asked to swap,
  the requester's slot time and note.

## Data

Migration 0014 adds `users.username TEXT NULL`, `users.username_changed_at TEXT NULL`, and a
`UNIQUE INDEX ... ON users(username COLLATE NOCASE) WHERE username IS NOT NULL`. The API is
`PUT /api/me/username {username}`, returning the updated `me`. `GET /api/me` includes `username` and
`usernameChangeableAt` (null when it can be changed now). Errors: VALIDATION_ERROR with a specific message for format or
reserved names, CONFLICT "That username is taken." for duplicates.

## Approaches considered

- **Chosen username, required before booking (chosen).** Unique, chosen by the user, and the user agrees to it.
- **First name + last initial (built first).** Not unique and exposes part of the real name; replaced.
- **Generated anonymous handles ("Candidate 4821").** Private, but people don't recognise or remember them, and it
  goes against the owner's request.

## Left to the builder

Screen layout and copy beyond the strings above. Follow the existing patterns in `api/src/routes/me.ts`, `profile`
features, `localCoreAdapter.ts` and the auth/onboarding flow.
