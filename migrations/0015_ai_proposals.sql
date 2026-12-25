-- Migration 0015 | Projects a connected AI proposes, waiting for the owner
--
-- Expand only: one new table with its change-log triggers. Nothing is rewritten.
-- Rollback: older code ignores the table.

CREATE TABLE ai_proposals (
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id),
  id            TEXT NOT NULL,
  ai_name       TEXT NOT NULL,
  connection_id TEXT NOT NULL,                -- which connection; the connection itself is kept with the sign-in
  name          TEXT NOT NULL,
  type          TEXT NOT NULL,
  description   TEXT,
  note          TEXT,                         -- its starting note, until the owner decides; kept 30 days when set aside
  status        TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'discarded')),
  project_id    TEXT,                         -- the project it became
  sent_at       TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX ai_proposals_by_status ON ai_proposals (workspace_id, status);

CREATE TRIGGER changes_ai_proposals_insert AFTER INSERT ON ai_proposals BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'ai_proposal', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_ai_proposals_update AFTER UPDATE ON ai_proposals BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'ai_proposal', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_ai_proposals_delete AFTER DELETE ON ai_proposals BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'ai_proposal', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
