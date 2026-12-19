-- Migration 0007 | Project profile for the project page banner
--
-- Expand only: four nullable columns on projects; nothing is rewritten.
--   description   short plain-text description shown on the banner
--   github_url    the project's GitHub repository (https://github.com/...)
--   website_url   the finished project's web page
--   logo_item_id  an artwork item in the project; its current version is shown
--                 beside the project name (like cover_item_id)
ALTER TABLE projects ADD COLUMN description TEXT;
ALTER TABLE projects ADD COLUMN github_url TEXT;
ALTER TABLE projects ADD COLUMN website_url TEXT;
ALTER TABLE projects ADD COLUMN logo_item_id TEXT;
