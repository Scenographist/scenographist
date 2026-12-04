-- #13: each scene's stage, derived on every validated write (worker/services/stage.ts).
-- No route accepts a stage from a client.
ALTER TABLE scenes ADD COLUMN stage TEXT NOT NULL DEFAULT 'brief'
  CHECK (stage IN ('brief','blockout','dressed','lit','handed_off'));
CREATE INDEX scenes_user_stage ON scenes(user_id, stage);
