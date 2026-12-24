-- Migration 0011 | The day a session's work was done
--
-- Expand only: one nullable column on journal_entries; nothing is rewritten.
-- work_date is a local calendar date (YYYY-MM-DD), like tasks.due_date, so a
-- note added later can still say when its work happened. Entries without one
-- count as the day they were saved. created_at keeps the time of saving.
-- Rollback: older code ignores the column.
ALTER TABLE journal_entries ADD COLUMN work_date TEXT
  CHECK (work_date IS NULL OR work_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]');
