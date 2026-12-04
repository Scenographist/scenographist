CREATE TABLE breakdowns (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 scene_id TEXT REFERENCES scenes(id) ON DELETE SET NULL,
 brief TEXT NOT NULL,
 discipline TEXT NOT NULL CHECK (discipline IN ('stage','film','game','architecture','interior')),
 fixed_dimensions TEXT,
 reference_keys TEXT NOT NULL DEFAULT '[]',
 header TEXT NOT NULL,
 rows TEXT NOT NULL DEFAULT '[]',
 status TEXT NOT NULL CHECK (status IN ('working','draft','confirmed','failed')),
 model_id TEXT NOT NULL,
 duration_ms INTEGER,
 error TEXT,
 quoted_credits REAL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX breakdowns_user_updated ON breakdowns(user_id,updated_at DESC);
