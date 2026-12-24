-- Migration 0014 | Work sessions of connected AIs, and their notes waiting for review
--
-- Expand only: one new table with its change-log triggers. Nothing is rewritten.
-- Rollback: older code ignores the table.

CREATE TABLE ai_sessions (
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id),
  id            TEXT NOT NULL,
  project_id    TEXT NOT NULL,
  ai_name       TEXT NOT NULL,
  connection_id TEXT NOT NULL,                -- which connection; the connection itself is kept with the sign-in
  since         TEXT,                         -- when this connection last read the project before this session
  started_at    TEXT,                         -- null when a note came without a session
  read_at       TEXT,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting', 'added', 'discarded')),
  note          TEXT,                         -- exactly as sent, until 30 days after it was added or discarded
  sent_at       TEXT,
  entry_id      TEXT,                         -- the journal entry it became
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects(workspace_id, id)
);
CREATE INDEX ai_sessions_by_project ON ai_sessions (workspace_id, project_id, connection_id);
CREATE INDEX ai_sessions_by_status ON ai_sessions (workspace_id, status);

CREATE TRIGGER changes_ai_sessions_insert AFTER INSERT ON ai_sessions BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'ai_session', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_ai_sessions_update AFTER UPDATE OF status, note, project_id ON ai_sessions BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'ai_session', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_ai_sessions_delete AFTER DELETE ON ai_sessions BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'ai_session', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
