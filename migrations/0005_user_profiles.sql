-- Migration 0005: self-service user profiles (resume / skills).
-- One row per user, created on the first save. List fields are JSON arrays validated by the API:
--   skills:     [{ "name": string, "level": "BEGINNER"|"INTERMEDIATE"|"ADVANCED"|"EXPERT" }]
--   experience: [{ "company", "title", "startDate": "YYYY-MM", "endDate": "YYYY-MM"|null, "description" }]
--   education:  [{ "institution", "degree", "field", "startYear", "endYear" }]

CREATE TABLE IF NOT EXISTS user_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  headline TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  phone TEXT,
  linkedin_url TEXT,
  github_url TEXT,
  portfolio_url TEXT,
  resume_url TEXT,
  years_experience INTEGER CHECK (years_experience IS NULL OR (years_experience BETWEEN 0 AND 60)),
  skills TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(skills) AND json_type(skills) = 'array'),
  experience TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(experience) AND json_type(experience) = 'array'),
  education TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(education) AND json_type(education) = 'array'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
