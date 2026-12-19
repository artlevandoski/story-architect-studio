-- Migration 0006 | Studio health (Milestone 5, production monitoring)
--
-- Expand only: two new tables, no existing table changes. They hold counts and
-- check results, never user content, request bodies or URLs.
--
-- health_checks: one row per daily (or on-demand) check. The Worker keeps the
-- most recent 90 and deletes older rows.
CREATE TABLE health_checks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ran_at     TEXT NOT NULL,
  trigger    TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  ok         INTEGER NOT NULL CHECK (ok IN (0, 1)),
  details    TEXT NOT NULL                -- JSON: counts only
);
CREATE INDEX health_checks_by_time ON health_checks (ran_at);

-- error_counts: unexpected server errors per UTC day and error class (for
-- example TypeError). Upserted when an API request fails unexpectedly.
CREATE TABLE error_counts (
  day      TEXT NOT NULL,                 -- YYYY-MM-DD (UTC)
  kind     TEXT NOT NULL,
  count    INTEGER NOT NULL DEFAULT 0,
  last_at  TEXT NOT NULL,
  PRIMARY KEY (day, kind)
);
