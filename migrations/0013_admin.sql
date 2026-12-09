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
-- The foreign keys are RESTRICT: an account that ever held, issued or revoked
-- a grant cannot be deleted out from under its history.
CREATE TABLE admin_grants (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  google_sub    TEXT NOT NULL CHECK (length(google_sub) BETWEEN 1 AND 255),
  -- NULL for the bootstrap grant, which no existing admin issued.
  granted_by    TEXT REFERENCES users (id) ON DELETE RESTRICT,
  granted_at    TEXT NOT NULL,
  reason        TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  revoked_at    TEXT,
  revoked_by    TEXT REFERENCES users (id) ON DELETE RESTRICT,
  revoke_reason TEXT
);
CREATE UNIQUE INDEX idx_admin_grants_active ON admin_grants (user_id) WHERE revoked_at IS NULL;

-- Grant invariants enforced by the database itself (ported from #165), so a
-- coding mistake or a hand-written statement cannot break them. A "usable"
-- grant is active and bound to the Google subject its user still holds: the
-- only kind that can open an admin session (services/admin/grants.ts).
--
-- History is permanent: no grant row is ever deleted.
CREATE TRIGGER admin_grants_no_delete BEFORE DELETE ON admin_grants
BEGIN
  SELECT RAISE(ABORT, 'admin_grants history is permanent');
END;
-- INSERT OR REPLACE resolves a conflict by deleting the existing row without
-- firing the delete trigger above or any update trigger below, so it could
-- un-revoke a grant (same id) or erase an active one (same user, through the
-- partial unique index). These two make every insert a genuinely new row
-- before any conflict resolution runs. The second message keeps "UNIQUE" so a
-- concurrent duplicate grant is still answered 409 (services/admin/grants.ts).
CREATE TRIGGER admin_grants_no_replace_id BEFORE INSERT ON admin_grants
WHEN EXISTS (SELECT 1 FROM admin_grants WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'admin grant id already exists: history is permanent');
END;
CREATE TRIGGER admin_grants_one_active BEFORE INSERT ON admin_grants
WHEN NEW.revoked_at IS NULL
  AND EXISTS (SELECT 1 FROM admin_grants WHERE user_id = NEW.user_id AND revoked_at IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE: this user already has an active admin grant');
END;
-- Bootstrap (a grant nobody issued) happens at most once, ever: only while no
-- grant, active or revoked, has existed.
CREATE TRIGGER admin_grants_bootstrap_once BEFORE INSERT ON admin_grants
WHEN NEW.granted_by IS NULL AND EXISTS (SELECT 1 FROM admin_grants)
BEGIN
  SELECT RAISE(ABORT, 'admin bootstrap is closed');
END;
-- A grant binds the subject the user holds right now, never a supplied one.
CREATE TRIGGER admin_grants_subject BEFORE INSERT ON admin_grants
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND google_id = NEW.google_sub)
BEGIN
  SELECT RAISE(ABORT, 'admin grant subject does not match the user');
END;
-- Only a holder of a usable grant can issue one.
CREATE TRIGGER admin_grants_issuer BEFORE INSERT ON admin_grants
WHEN NEW.granted_by IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM admin_grants g JOIN users u ON u.id = g.user_id
   WHERE g.user_id = NEW.granted_by AND g.revoked_at IS NULL AND u.google_id = g.google_sub)
BEGIN
  SELECT RAISE(ABORT, 'admin grant issuer has no usable grant');
END;
-- The only update is the one-way transition to revoked, with who, when and
-- why; every original column is immutable and a revocation is final.
CREATE TRIGGER admin_grants_revoke_only BEFORE UPDATE ON admin_grants
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_by IS NULL
  OR NEW.revoke_reason IS NULL OR length(trim(NEW.revoke_reason)) NOT BETWEEN 1 AND 500
  OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id
  OR NEW.google_sub IS NOT OLD.google_sub OR NEW.granted_by IS NOT OLD.granted_by
  OR NEW.granted_at IS NOT OLD.granted_at OR NEW.reason IS NOT OLD.reason
BEGIN
  SELECT RAISE(ABORT, 'admin grant is immutable except for one revocation');
END;
-- Only a holder of a usable grant can revoke one.
CREATE TRIGGER admin_grants_revoker BEFORE UPDATE ON admin_grants
WHEN NOT EXISTS (
  SELECT 1 FROM admin_grants g JOIN users u ON u.id = g.user_id
   WHERE g.user_id = NEW.revoked_by AND g.revoked_at IS NULL AND u.google_id = g.google_sub)
BEGIN
  SELECT RAISE(ABORT, 'admin grant revoker has no usable grant');
END;
-- The last usable grant cannot be revoked. Writes are serialised, so two
-- admins revoking each other at the same moment cannot leave none.
CREATE TRIGGER admin_grants_last_usable BEFORE UPDATE ON admin_grants
WHEN NOT EXISTS (
  SELECT 1 FROM admin_grants g JOIN users u ON u.id = g.user_id
   WHERE g.id <> OLD.id AND g.revoked_at IS NULL AND u.google_id = g.google_sub)
BEGIN
  SELECT RAISE(ABORT, 'admin_last_usable_grant');
END;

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
