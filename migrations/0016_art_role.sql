-- Migration 0016 | Logos and covers that stay out of the Artwork tab
--
-- Expand only: one nullable column; nothing is rewritten and the items table is
-- not rebuilt. The change-log triggers from 0004 cover the new column.
-- Rollback: older code ignores the column and lists these pictures as artwork.

-- Artwork uploaded as a project's logo or cover. Null is ordinary artwork.
ALTER TABLE items ADD COLUMN art_role TEXT CHECK (art_role IS NULL OR art_role IN ('logo', 'cover'));
