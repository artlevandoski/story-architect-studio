-- Migration 0012 | Steps, where things stand, AI details, task types and questions
--
-- Expand only: nullable columns and one new table; nothing is rewritten and the
-- items table is not rebuilt. The change-log triggers from 0004 cover the new
-- columns; the new table gets its own three.
-- Rollback: older code ignores the columns and the table.

-- The next action's steps, one per line. Null means next_action is text from
-- before steps existed: its first line is the action and the rest its steps.
ALTER TABLE projects ADD COLUMN next_steps TEXT;

-- Where things stand: what works, what is half done and what is broken, with
-- the local day and the person or AI who reported it.
ALTER TABLE projects ADD COLUMN standing_works TEXT;
ALTER TABLE projects ADD COLUMN standing_half_done TEXT;
ALTER TABLE projects ADD COLUMN standing_broken TEXT;
ALTER TABLE projects ADD COLUMN standing_date TEXT
  CHECK (standing_date IS NULL OR standing_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]');
ALTER TABLE projects ADD COLUMN standing_by TEXT;

-- A session done by an AI: its name, the commit and the note exactly as written.
ALTER TABLE journal_entries ADD COLUMN ai_name TEXT;
ALTER TABLE journal_entries ADD COLUMN commit_ref TEXT;
ALTER TABLE journal_entries ADD COLUMN full_note TEXT;

-- To do or Test. Null is To do. A task's details are in items.body.
ALTER TABLE tasks ADD COLUMN task_type TEXT CHECK (task_type IS NULL OR task_type IN ('todo', 'test'));

-- Who made a decision. Null when it was not recorded.
ALTER TABLE items ADD COLUMN decided_by TEXT;

CREATE TABLE questions (
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id),
  id            TEXT NOT NULL,
  project_id    TEXT NOT NULL,
  author_id     TEXT NOT NULL REFERENCES users(id),
  question      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'dismissed')),
  answer        TEXT,
  asked_by      TEXT,                         -- a person or an AI, for display
  answered_at   TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT,
  revision      INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects(workspace_id, id)
);
CREATE INDEX questions_by_project ON questions (workspace_id, project_id, status);

CREATE TRIGGER changes_questions_insert AFTER INSERT ON questions BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'question', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_questions_update AFTER UPDATE ON questions BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'question', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_questions_delete AFTER DELETE ON questions BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'question', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
