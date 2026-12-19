-- Milestone 5 follow-up: what was done last on a project, shown as "Where you
-- left off" on its banner. Additive only: one nullable column. Nothing is
-- filled in for existing projects; their next action is unchanged.
ALTER TABLE projects ADD COLUMN last_action TEXT;
