-- Super admin grants (#126), request telemetry (#127) and the tables the
-- operations overview reads (#128). Additive only: new tables and two nullable
-- session columns. The previous Worker ignores all of it.

-- How a session was authenticated. Rows that predate this migration stay NULL
-- and can therefore never be admin sessions; the user signs in again.
ALTER TABLE sessions ADD COLUMN auth_method TEXT
  CHECK (auth_method IS NULL OR auth_method IN ('password','google','twitter'));
-- The provider subject the session was authenticated as (Google `sub`).
ALTER TABLE sessions ADD COLUMN auth_subject TEXT;

-- A grant is keyed by the immutable user id and bound to the Google subject
-- that held the account when it was granted. Rows are never deleted: a
-- revocation fills revoked_at, so "has a grant ever existed" stays answerable.
CREATE TABLE admin_grants (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id),
  google_sub    TEXT NOT NULL,
  -- NULL for the bootstrap grant, which no existing admin issued.
  granted_by    TEXT,
  granted_at    TEXT NOT NULL,
  reason        TEXT NOT NULL,
  revoked_at    TEXT,
  revoked_by    TEXT,
  revoke_reason TEXT
);
CREATE UNIQUE INDEX idx_admin_grants_active ON admin_grants (user_id) WHERE revoked_at IS NULL;

-- Append-only audit trail. actor_user_id is deliberately not a foreign key:
-- the trail must outlive the account it describes.
CREATE TABLE admin_audit (
  id             TEXT PRIMARY KEY,
  at             TEXT NOT NULL,
  actor_user_id  TEXT,
  action         TEXT NOT NULL,
  target         TEXT,
  reason         TEXT,
  outcome        TEXT NOT NULL,
  correlation_id TEXT
);
CREATE INDEX idx_admin_audit_at ON admin_audit (at DESC, id DESC);
CREATE INDEX idx_admin_audit_actor ON admin_audit (actor_user_id, at DESC);

-- No code path updates or deletes audit rows; these make a coding mistake
-- fail loudly instead of rewriting history. The insert guard closes the one
-- way around the other two: INSERT OR REPLACE over an existing id removes the
-- old row without firing a delete trigger.
CREATE TRIGGER admin_audit_no_update BEFORE UPDATE ON admin_audit
BEGIN
  SELECT RAISE(ABORT, 'admin_audit is append-only');
END;
CREATE TRIGGER admin_audit_no_delete BEFORE DELETE ON admin_audit
BEGIN
  SELECT RAISE(ABORT, 'admin_audit is append-only');
END;
CREATE TRIGGER admin_audit_no_replace BEFORE INSERT ON admin_audit
WHEN EXISTS (SELECT 1 FROM admin_audit WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'admin_audit is append-only');
END;

-- Per-minute request rollups. `route` is the matched route pattern
-- ("/api/scenes/:id"), never a concrete path. No user ids, addresses, query
-- strings or bodies are stored here or in the two tables below.
CREATE TABLE request_rollups (
  minute       TEXT NOT NULL,
  route        TEXT NOT NULL,
  status_class TEXT NOT NULL CHECK (status_class IN ('2xx','3xx','4xx','5xx')),
  count        INTEGER NOT NULL DEFAULT 0,
  total_ms     INTEGER NOT NULL DEFAULT 0,
  max_ms       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (minute, route, status_class)
);

-- A sample of recent 5xx responses, capped to the newest rows by the Worker.
CREATE TABLE request_errors (
  correlation_id TEXT PRIMARY KEY,
  at             TEXT NOT NULL,
  route          TEXT NOT NULL,
  status         INTEGER NOT NULL,
  duration_ms    INTEGER NOT NULL,
  job_id         TEXT,
  export_id      TEXT
);
CREATE INDEX idx_request_errors_at ON request_errors (at DESC);

-- Sign-in outcome and rate-limit counters, by minute and kind only.
CREATE TABLE auth_events (
  minute TEXT NOT NULL,
  kind   TEXT NOT NULL,
  count  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (minute, kind)
);
