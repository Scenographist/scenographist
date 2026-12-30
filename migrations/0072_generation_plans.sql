-- One stored plan for everything a request asks for, and what became of each step (#1214).
CREATE TABLE generation_plans (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project_id      TEXT REFERENCES projects (id) ON DELETE CASCADE,
  scene_id        TEXT REFERENCES scenes (id) ON DELETE CASCADE,
  -- The revision that the next step expects. A step that changes the scene moves it on.
  scene_revision  INTEGER,
  -- Chosen by the caller. The same one again gives the same plan.
  request_id      TEXT NOT NULL,
  request_sha256  TEXT NOT NULL,
  -- A message, a command or an action of the Studio that this plan answers.
  origin_kind     TEXT CHECK (origin_kind IS NULL OR origin_kind IN ('message','command','studio')),
  origin_id       TEXT,
  plan_json       TEXT NOT NULL,
  -- Every write counts it up, so two writers can't both build on the same state.
  version         INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (user_id, request_id)
);
CREATE INDEX generation_plans_scene ON generation_plans (user_id, scene_id, created_at DESC);

CREATE TABLE generation_plan_steps (
  plan_id         TEXT NOT NULL REFERENCES generation_plans (id) ON DELETE CASCADE,
  step_id         TEXT NOT NULL,
  user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  attempt         INTEGER NOT NULL DEFAULT 0,
  operation_id    TEXT,
  fingerprint     TEXT,
  state           TEXT NOT NULL DEFAULT 'idle' CHECK (state IN ('idle','running','done','failed','cancelled')),
  outputs_json    TEXT NOT NULL DEFAULT '[]',
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (plan_id, step_id)
);
CREATE UNIQUE INDEX generation_plan_steps_operation ON generation_plan_steps (operation_id);

-- The plan and the run that a job or a breakdown belongs to. Empty for everything made without a plan.
ALTER TABLE generation_jobs ADD COLUMN plan_id TEXT REFERENCES generation_plans (id) ON DELETE SET NULL;
ALTER TABLE generation_jobs ADD COLUMN plan_operation_id TEXT;
ALTER TABLE breakdowns ADD COLUMN plan_id TEXT REFERENCES generation_plans (id) ON DELETE SET NULL;
ALTER TABLE breakdowns ADD COLUMN plan_operation_id TEXT;
CREATE INDEX generation_jobs_plan ON generation_jobs (plan_id);
CREATE INDEX breakdowns_plan ON breakdowns (plan_id);
