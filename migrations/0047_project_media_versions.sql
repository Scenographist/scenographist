CREATE TABLE project_media_versions (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  digest TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  policy_version TEXT NOT NULL,
  verifier TEXT NOT NULL,
  media_type TEXT,
  state TEXT NOT NULL CHECK (state IN ('staging','pending','verifying','unavailable','released','rejected','revoked')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((state = 'verifying') = (lease_until IS NOT NULL)),
  CHECK (state <> 'released' OR (media_type IS NOT NULL AND attempts > 0)),
  PRIMARY KEY (project_id, tenant_id, source_id, revision)
);
