-- Questions can be moved to the trash like journal entries (migration 0009).
-- The owner approved this rebuild on 24 December 2026. SQLite cannot change a CHECK constraint in
-- place, so the trash table is rebuilt with 'question' allowed. Every existing
-- row is copied unchanged; nothing else refers to this table.
CREATE TABLE trash_new (
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id),
  id            TEXT NOT NULL,
  entity        TEXT NOT NULL CHECK (entity IN ('project', 'item', 'event', 'journal', 'question')),
  entity_id     TEXT NOT NULL,
  kind          TEXT NOT NULL,                -- project type, item kind, event kind or journal kind, for display
  title         TEXT NOT NULL,
  project_id    TEXT,                         -- the project an item, event, journal entry or question belonged to
  deleted_at    TEXT NOT NULL,                -- the exact deleted_at written to every trashed row
  deleted_by    TEXT NOT NULL REFERENCES users(id),
  purge_after   TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, entity, entity_id)
);
INSERT INTO trash_new (workspace_id, id, entity, entity_id, kind, title, project_id, deleted_at, deleted_by, purge_after)
  SELECT workspace_id, id, entity, entity_id, kind, title, project_id, deleted_at, deleted_by, purge_after FROM trash;
DROP TABLE trash;
ALTER TABLE trash_new RENAME TO trash;
CREATE INDEX trash_by_purge ON trash (workspace_id, purge_after);
