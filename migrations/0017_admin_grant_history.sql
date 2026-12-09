-- #126 follow-up: make grant history permanent in storage, not only in code.
-- Ported from the triggers in PR #165 onto #166's admin_grants schema. Code
-- already never deletes or rewrites a grant; these make a coding mistake or a
-- console query fail loudly instead of reopening bootstrap or erasing who held
-- authority. Additive: triggers only. Rollback: drop the four triggers.

-- Deleting a grant would also reopen the first-operator bootstrap, which only
-- checks that no grant has ever existed.
CREATE TRIGGER admin_grants_no_delete BEFORE DELETE ON admin_grants
BEGIN
  SELECT RAISE(ABORT, 'admin_grants keeps its history');
END;

-- The only permitted update is the one revocation of an active grant, with
-- who revoked it and a reason. Identity, binding and grant fields never change.
CREATE TRIGGER admin_grants_revoke_only BEFORE UPDATE ON admin_grants
WHEN OLD.revoked_at IS NOT NULL
  OR NEW.revoked_at IS NULL OR NEW.revoked_by IS NULL
  OR NEW.revoke_reason IS NULL OR length(trim(NEW.revoke_reason)) = 0
  OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id
  OR NEW.google_sub IS NOT OLD.google_sub OR NEW.granted_by IS NOT OLD.granted_by
  OR NEW.granted_at IS NOT OLD.granted_at OR NEW.reason IS NOT OLD.reason
BEGIN
  SELECT RAISE(ABORT, 'admin_grants rows are immutable except for one revocation');
END;

-- A grant with no issuer is the bootstrap grant, and there is only ever one.
CREATE TRIGGER admin_grants_bootstrap_once BEFORE INSERT ON admin_grants
WHEN NEW.granted_by IS NULL AND EXISTS (SELECT 1 FROM admin_grants)
BEGIN
  SELECT RAISE(ABORT, 'admin bootstrap already used');
END;

-- A grant binds the Google subject the account holds at the moment of grant.
CREATE TRIGGER admin_grants_subject_bound BEFORE INSERT ON admin_grants
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND google_id = NEW.google_sub)
BEGIN
  SELECT RAISE(ABORT, 'admin grant subject does not match the account');
END;
