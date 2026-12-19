-- Story Architect Studio | Migration 0004 | Sync and sign-in (milestone 4)
-- Expand only: adds tables, columns and triggers. No existing column changes
-- meaning and no table is rebuilt. Older code keeps working: it never reads the
-- new columns, and the triggers only append to the new change log.

-- Ordered change log per workspace, filled by triggers so that no write path
-- can forget it. Devices read it with GET /sync?after=<seq>. AUTOINCREMENT
-- guarantees a sequence number is never reused, even after old rows are pruned.
-- 'delete' marks a soft delete (deleted_at set) or a removed row.
CREATE TABLE changes (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id  TEXT NOT NULL,
  entity        TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  op            TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
  changed_at    TEXT NOT NULL
);
CREATE INDEX changes_by_workspace ON changes (workspace_id, seq);

-- Highest pruned sequence per workspace. A device whose cursor is older must
-- reload everything (full reconciliation).
ALTER TABLE workspaces ADD COLUMN sync_floor INTEGER NOT NULL DEFAULT 0;

-- Email from the identity provider (Cloudflare Access), for display and the
-- owner allowlist. Null for local test identities.
ALTER TABLE users ADD COLUMN email TEXT;


CREATE TRIGGER changes_projects_insert AFTER INSERT ON projects BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'project', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_projects_update AFTER UPDATE ON projects BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'project', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_projects_delete AFTER DELETE ON projects BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'project', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_items_insert AFTER INSERT ON items BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'item', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_items_update AFTER UPDATE ON items BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'item', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_items_delete AFTER DELETE ON items BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'item', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_pins_insert AFTER INSERT ON pins BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'pin', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_pins_update AFTER UPDATE ON pins BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'pin', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_pins_delete AFTER DELETE ON pins BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'pin', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_tasks_insert AFTER INSERT ON tasks BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'task', NEW.item_id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_tasks_update AFTER UPDATE ON tasks BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'task', NEW.item_id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_tasks_delete AFTER DELETE ON tasks BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'task', OLD.item_id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_events_insert AFTER INSERT ON events BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'event', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_events_update AFTER UPDATE ON events BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'event', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_events_delete AFTER DELETE ON events BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'event', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_assets_insert AFTER INSERT ON assets BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'asset', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_assets_update AFTER UPDATE ON assets BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'asset', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_assets_delete AFTER DELETE ON assets BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'asset', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_links_insert AFTER INSERT ON links BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'link', NEW.item_id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_links_update AFTER UPDATE ON links BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'link', NEW.item_id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_links_delete AFTER DELETE ON links BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'link', OLD.item_id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_tags_insert AFTER INSERT ON tags BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'tag', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_tags_update AFTER UPDATE ON tags BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'tag', NEW.id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_tags_delete AFTER DELETE ON tags BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'tag', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_item_tags_insert AFTER INSERT ON item_tags BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'item_tag', NEW.item_id || '/' || NEW.tag_id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_item_tags_update AFTER UPDATE ON item_tags BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'item_tag', NEW.item_id || '/' || NEW.tag_id, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_item_tags_delete AFTER DELETE ON item_tags BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'item_tag', OLD.item_id || '/' || OLD.tag_id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_journal_entries_insert AFTER INSERT ON journal_entries BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'journal', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_journal_entries_update AFTER UPDATE ON journal_entries BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'journal', NEW.id, CASE WHEN NEW.deleted_at IS NULL THEN 'upsert' ELSE 'delete' END, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_journal_entries_delete AFTER DELETE ON journal_entries BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'journal', OLD.id, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_task_occurrences_insert AFTER INSERT ON task_occurrences BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'task_occurrence', NEW.task_id || '/' || NEW.occurrence_date, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_task_occurrences_update AFTER UPDATE ON task_occurrences BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'task_occurrence', NEW.task_id || '/' || NEW.occurrence_date, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_task_occurrences_delete AFTER DELETE ON task_occurrences BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'task_occurrence', OLD.task_id || '/' || OLD.occurrence_date, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER changes_reminder_states_insert AFTER INSERT ON reminder_states BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'reminder_state', NEW.key, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_reminder_states_update AFTER UPDATE ON reminder_states BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (NEW.workspace_id, 'reminder_state', NEW.key, 'upsert', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
CREATE TRIGGER changes_reminder_states_delete AFTER DELETE ON reminder_states BEGIN
  INSERT INTO changes (workspace_id, entity, entity_id, op, changed_at)
  VALUES (OLD.workspace_id, 'reminder_state', OLD.key, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
