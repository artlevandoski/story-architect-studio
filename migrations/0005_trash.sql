-- Story Architect Studio | Migration 0005: trash
--
-- Expand only. Moving a project, item or event to the trash sets deleted_at on
-- it and on everything that belongs to it, all with the same timestamp. A trash
-- entry records that timestamp, so restoring clears exactly those rows and
-- leaves anything that was deleted separately, earlier, in the trash.
--
-- Entries are kept for 30 days (purge_after), then the rows and their private
-- artwork objects are removed for good. "Delete forever" does the same sooner.
-- Rollback: forward-only. Dropping the table later only loses the ability to
-- restore; the rows themselves stay soft-deleted.

CREATE TABLE trash (
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id),
  id            TEXT NOT NULL,
  entity        TEXT NOT NULL CHECK (entity IN ('project', 'item', 'event')),
  entity_id     TEXT NOT NULL,
  kind          TEXT NOT NULL,                -- project type, item kind or event kind, for display
  title         TEXT NOT NULL,
  project_id    TEXT,                         -- the project an item or event belonged to
  deleted_at    TEXT NOT NULL,                -- the exact deleted_at written to every trashed row
  deleted_by    TEXT NOT NULL REFERENCES users(id),
  purge_after   TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, entity, entity_id)
);
CREATE INDEX trash_by_purge ON trash (workspace_id, purge_after);
