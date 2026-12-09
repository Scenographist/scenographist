-- Additive identity provenance. Legacy sessions deliberately have no admin authority.
ALTER TABLE sessions ADD COLUMN auth_context TEXT CHECK (auth_context IS NULL OR json_valid(auth_context));

CREATE TABLE admin_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  google_subject TEXT NOT NULL CHECK(length(google_subject) BETWEEN 1 AND 255),
  granted_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  granted_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  grant_request_id TEXT NOT NULL UNIQUE,
  grant_correlation_id TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  revoke_reason TEXT,
  revoke_request_id TEXT UNIQUE,
  revoke_correlation_id TEXT
);
CREATE UNIQUE INDEX admin_one_active_grant ON admin_grants(user_id) WHERE revoked_at IS NULL;
CREATE INDEX admin_grant_history ON admin_grants(user_id, granted_at);

-- Intentionally no user FK/cascade: audit evidence must survive account changes.
CREATE TABLE admin_audit (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  reason TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('succeeded','refused')),
  correlation_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX admin_audit_time ON admin_audit(created_at, id);
CREATE INDEX admin_audit_correlation ON admin_audit(correlation_id, created_at, id);
CREATE TRIGGER admin_audit_no_update BEFORE UPDATE ON admin_audit BEGIN
  SELECT RAISE(ABORT, 'admin_audit_append_only');
END;
CREATE TRIGGER admin_audit_no_delete BEFORE DELETE ON admin_audit BEGIN
  SELECT RAISE(ABORT, 'admin_audit_append_only');
END;
CREATE TRIGGER admin_grants_no_delete BEFORE DELETE ON admin_grants BEGIN
  SELECT RAISE(ABORT, 'admin_grant_history_required');
END;
CREATE TRIGGER admin_bootstrap_once BEFORE INSERT ON admin_grants
WHEN NEW.granted_by IS NULL AND EXISTS(SELECT 1 FROM admin_grants) BEGIN
  SELECT RAISE(ABORT, 'admin_bootstrap_closed');
END;
CREATE TRIGGER admin_grant_subject BEFORE INSERT ON admin_grants
WHEN NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id AND google_id=NEW.google_subject) BEGIN
  SELECT RAISE(ABORT, 'admin_subject_mismatch');
END;
CREATE TRIGGER admin_grant_monotonic BEFORE UPDATE ON admin_grants
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_by IS NULL
  OR NEW.revoke_reason IS NULL OR length(trim(NEW.revoke_reason)) NOT BETWEEN 1 AND 500
  OR NEW.revoke_correlation_id IS NULL OR NEW.revoke_request_id IS NULL
  OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id
  OR NEW.google_subject IS NOT OLD.google_subject OR NEW.granted_by IS NOT OLD.granted_by
  OR NEW.granted_at IS NOT OLD.granted_at OR NEW.reason IS NOT OLD.reason
  OR NEW.grant_correlation_id IS NOT OLD.grant_correlation_id
  OR NEW.grant_request_id IS NOT OLD.grant_request_id BEGIN
  SELECT RAISE(ABORT, 'admin_grant_immutable');
END;
CREATE TRIGGER admin_last_grant BEFORE UPDATE ON admin_grants
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
  AND (SELECT count(*) FROM admin_grants WHERE revoked_at IS NULL) <= 1 BEGIN
  SELECT RAISE(ABORT, 'admin_last_grant');
END;
CREATE TRIGGER admin_grant_audit AFTER INSERT ON admin_grants BEGIN
  INSERT INTO admin_audit(id,actor_user_id,action,target,reason,outcome,correlation_id,created_at)
  SELECT NEW.grant_request_id,NEW.user_id,'admin.bootstrap',NEW.user_id,NEW.reason,
    'succeeded',NEW.grant_correlation_id,NEW.granted_at WHERE NEW.granted_by IS NULL;
  INSERT INTO admin_audit(id,actor_user_id,action,target,reason,outcome,correlation_id,created_at)
  SELECT NEW.grant_request_id,NEW.granted_by,'admin.grant',NEW.user_id,NEW.reason,
    'succeeded',NEW.grant_correlation_id,NEW.granted_at WHERE NEW.granted_by IS NOT NULL;
END;
CREATE TRIGGER admin_revoke_audit AFTER UPDATE ON admin_grants BEGIN
  INSERT INTO admin_audit(id,actor_user_id,action,target,reason,outcome,correlation_id,created_at)
  VALUES(NEW.revoke_request_id,NEW.revoked_by,'admin.revoke',NEW.id,
    NEW.revoke_reason,'succeeded',NEW.revoke_correlation_id,NEW.revoked_at);
END;
