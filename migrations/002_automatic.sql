-- Renders asked for by an automation, not by hand, and the videos they made: the admin app
-- deletes such a video after it is shared.

ALTER TABLE render_jobs ADD COLUMN automatic boolean NOT NULL DEFAULT false;
ALTER TABLE videos ADD COLUMN automatic boolean NOT NULL DEFAULT false;
