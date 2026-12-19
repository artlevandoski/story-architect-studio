-- Milestone 5 follow-up: a profile picture for each person, shown by their name.
-- Additive only: three nullable columns on users. The picture is a small square
-- image (at most 256 KB) made in the browser, stored in the database so it is
-- covered by the database backup with no separate media copy.
ALTER TABLE users ADD COLUMN avatar BLOB;
ALTER TABLE users ADD COLUMN avatar_type TEXT CHECK (avatar_type IS NULL OR avatar_type IN ('image/png', 'image/jpeg', 'image/webp'));
ALTER TABLE users ADD COLUMN avatar_updated_at TEXT;
