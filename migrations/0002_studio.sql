-- Migration 0002 | Milestone 2 studio
-- Immutable once applied anywhere (UPGRADE_POLICY.md).
--
-- Expand step. Everything here is additive for existing readers:
--  * items is rebuilt only to widen its kind CHECK (adds artwork, link, decision)
--    and to add a nullable asset_id. Every existing row and column is copied
--    unchanged. SQLite cannot alter a CHECK in place, so the table is held in a
--    copy, recreated and refilled with foreign keys deferred to commit. (No
--    rename: renaming would rewrite the references held by pins and tasks.)
--  * projects gains nullable cover_item_id, template_key and template_version.
--    projects.cover_asset_id (0001) is left in place and unused; retire it in a
--    later reviewed release.
--  * New tables: assets (immutable versions), links, tags, item_tags,
--    revisions, journal_entries.
--
-- Hosted environments: take and verify a pre-migration snapshot first
-- (DATA_PROTECTION.md). Rollback is forward-only: older application code keeps
-- working against this schema because no existing column changed meaning.
-- Locally, rollback means discarding .wrangler/state.

PRAGMA defer_foreign_keys = true;

-- Hold the rows in a plain copy, drop and recreate items with the wider CHECK,
-- then insert the rows back. Inserting the parent rows after the drop is what
-- lets SQLite clear the deferred foreign key violations that the drop records
-- for pins, tasks and source_item_id, so the commit-time check passes.
CREATE TABLE items_hold AS SELECT * FROM items;
DROP TABLE items;

CREATE TABLE items (
  workspace_id    TEXT NOT NULL REFERENCES workspaces(id),
  id              TEXT NOT NULL,
  project_id      TEXT,
  kind            TEXT NOT NULL CHECK (kind IN ('idea', 'task', 'note', 'artwork', 'link', 'decision')),
  title           TEXT NOT NULL,
  body            TEXT NOT NULL DEFAULT '',
  approval_state  TEXT,                       -- artwork: concept | approved; decision: proposed | approved
  source_item_id  TEXT,
  asset_id        TEXT,                       -- artwork: the asset version currently shown
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  revision        INTEGER NOT NULL DEFAULT 1,
  deleted_at      TEXT,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id),
  FOREIGN KEY (workspace_id, source_item_id) REFERENCES items (workspace_id, id)
);

INSERT INTO items (workspace_id, id, project_id, kind, title, body, approval_state, source_item_id,
                   created_at, updated_at, revision, deleted_at)
SELECT workspace_id, id, project_id, kind, title, body, approval_state, source_item_id,
       created_at, updated_at, revision, deleted_at
FROM items_hold;

DROP TABLE items_hold;
CREATE INDEX items_by_project ON items (workspace_id, project_id, created_at);
CREATE INDEX items_by_kind ON items (workspace_id, kind, created_at);

ALTER TABLE projects ADD COLUMN cover_item_id TEXT;      -- an artwork item; its current version is the cover
ALTER TABLE projects ADD COLUMN template_key TEXT;       -- template copied once at creation
ALTER TABLE projects ADD COLUMN template_version INTEGER;

-- Artwork versions. Each upload or replacement is a new immutable row and a new
-- private object; nothing is overwritten. status moves pending -> ready once
-- the stored objects match the declared size, type and SHA-256 digest.
CREATE TABLE assets (
  workspace_id   TEXT NOT NULL,
  id             TEXT NOT NULL,
  item_id        TEXT NOT NULL,
  version        INTEGER NOT NULL CHECK (version >= 1),
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
  content_type   TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  bytes          INTEGER NOT NULL CHECK (bytes > 0),
  digest         TEXT NOT NULL,               -- SHA-256 hex of the original
  width          INTEGER,
  height         INTEGER,
  original_key   TEXT NOT NULL,               -- private R2 object key, never shown to clients
  original_ok    INTEGER NOT NULL DEFAULT 0 CHECK (original_ok IN (0, 1)),
  thumb_type     TEXT NOT NULL CHECK (thumb_type IN ('image/png', 'image/jpeg', 'image/webp')),
  thumb_bytes    INTEGER NOT NULL CHECK (thumb_bytes > 0),
  thumb_digest   TEXT NOT NULL,
  thumb_key      TEXT NOT NULL,
  thumb_ok       INTEGER NOT NULL DEFAULT 0 CHECK (thumb_ok IN (0, 1)),
  author_id      TEXT NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  revision       INTEGER NOT NULL DEFAULT 1,
  deleted_at     TEXT,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, item_id, version),
  UNIQUE (original_key),
  UNIQUE (thumb_key),
  FOREIGN KEY (workspace_id, item_id) REFERENCES items (workspace_id, id)
);
CREATE INDEX assets_by_item ON assets (workspace_id, item_id, version);

-- Saved web links (Dropbox, Suno, GitHub, OneDrive, ChatGPT, Claude...). The
-- server never fetches them. URLs are kept out of logs.
CREATE TABLE links (
  workspace_id  TEXT NOT NULL,
  item_id       TEXT NOT NULL,
  url           TEXT NOT NULL,
  host          TEXT NOT NULL,
  provider      TEXT NOT NULL,
  private       INTEGER NOT NULL DEFAULT 0 CHECK (private IN (0, 1)),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  revision      INTEGER NOT NULL DEFAULT 1,
  deleted_at    TEXT,
  PRIMARY KEY (workspace_id, item_id),
  FOREIGN KEY (workspace_id, item_id) REFERENCES items (workspace_id, id)
);

CREATE TABLE tags (
  workspace_id  TEXT NOT NULL,
  id            TEXT NOT NULL,
  name          TEXT NOT NULL COLLATE NOCASE,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, name)
);

CREATE TABLE item_tags (
  workspace_id  TEXT NOT NULL,
  item_id       TEXT NOT NULL,
  tag_id        TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (workspace_id, item_id, tag_id),
  FOREIGN KEY (workspace_id, item_id) REFERENCES items (workspace_id, id),
  FOREIGN KEY (workspace_id, tag_id) REFERENCES tags (workspace_id, id)
);
CREATE INDEX item_tags_by_tag ON item_tags (workspace_id, tag_id);

-- Revision history: the previous state of an entity before each edit.
CREATE TABLE revisions (
  workspace_id     TEXT NOT NULL,
  id               TEXT NOT NULL,
  entity_type      TEXT NOT NULL CHECK (entity_type IN ('item', 'project')),
  entity_id        TEXT NOT NULL,
  entity_revision  INTEGER NOT NULL,          -- the revision number the snapshot had
  snapshot         TEXT NOT NULL,             -- JSON of the previous state
  author_id        TEXT NOT NULL REFERENCES users(id),
  created_at       TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX revisions_by_entity ON revisions (workspace_id, entity_type, entity_id, entity_revision);

-- Project journal: session summaries (completed work, next action, blockers,
-- references) and free entries. Timestamped with the author's user ID.
CREATE TABLE journal_entries (
  workspace_id  TEXT NOT NULL,
  id            TEXT NOT NULL,
  project_id    TEXT NOT NULL,
  author_id     TEXT NOT NULL REFERENCES users(id),
  kind          TEXT NOT NULL CHECK (kind IN ('session', 'entry')),
  body          TEXT NOT NULL DEFAULT '',     -- session: completed work; entry: the text
  next_action   TEXT,
  blockers      TEXT,
  refs          TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  revision      INTEGER NOT NULL DEFAULT 1,
  deleted_at    TEXT,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id)
);
CREATE INDEX journal_by_project ON journal_entries (workspace_id, project_id, created_at);
