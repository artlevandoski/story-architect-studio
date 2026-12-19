-- Story Architect Studio | Migration 0003 | Calendar (milestone 3)
-- Expand only: adds columns and tables. No existing column changes meaning and
-- no table is rebuilt. Older code keeps working because every new column is
-- nullable or has a default.

-- Events: recurrence, exceptions, reminders and imported calendar identity.
ALTER TABLE events ADD COLUMN recurrence TEXT;                            -- RRULE text for a series
ALTER TABLE events ADD COLUMN exdates TEXT NOT NULL DEFAULT '[]';         -- JSON list of cancelled local dates
ALTER TABLE events ADD COLUMN series_id TEXT;                             -- an edited occurrence points at its series
ALTER TABLE events ADD COLUMN original_date TEXT;                         -- the series date it replaces
ALTER TABLE events ADD COLUMN reminders TEXT NOT NULL DEFAULT '[]';       -- JSON list of minutes before the start
ALTER TABLE events ADD COLUMN ics_uid TEXT;                               -- UID from an imported file

-- SQLite cannot add a composite foreign key with ALTER TABLE; the API checks
-- that series_id names an event in the same workspace. One edited occurrence
-- per series date.
CREATE UNIQUE INDEX events_one_override
  ON events (workspace_id, series_id, original_date)
  WHERE series_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX events_series ON events (workspace_id, recurrence) WHERE recurrence IS NOT NULL;

-- Repeating tasks: one task record; completion is tracked per occurrence.
ALTER TABLE tasks ADD COLUMN recurrence TEXT;

CREATE TABLE task_occurrences (
  workspace_id    TEXT NOT NULL,
  task_id         TEXT NOT NULL,
  occurrence_date TEXT NOT NULL,                -- local date of the occurrence
  completed_at    TEXT NOT NULL,
  author_id       TEXT NOT NULL,
  PRIMARY KEY (workspace_id, task_id, occurrence_date),
  FOREIGN KEY (workspace_id, task_id) REFERENCES tasks (workspace_id, item_id)
);

-- Reminder state per occurrence and offset. The key makes alerts idempotent:
-- a retried dismiss or snooze updates the same row.
CREATE TABLE reminder_states (
  workspace_id  TEXT NOT NULL,
  key           TEXT NOT NULL,                  -- "<event id>|<occurrence date or single>|<minutes>"
  event_id      TEXT NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('dismissed', 'snoozed')),
  snooze_until  TEXT,
  updated_at    TEXT NOT NULL,
  author_id     TEXT NOT NULL,
  PRIMARY KEY (workspace_id, key),
  FOREIGN KEY (workspace_id, event_id) REFERENCES events (workspace_id, id),
  CHECK (state = 'dismissed' OR snooze_until IS NOT NULL)
);

-- Timed work sessions.
ALTER TABLE projects ADD COLUMN session_started_at TEXT;
ALTER TABLE journal_entries ADD COLUMN duration_min INTEGER;
