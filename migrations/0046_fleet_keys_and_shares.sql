-- Local fleet fixture only: which keys signed a release, and nodes given up for another tenant.
CREATE TABLE fleet_release_signatures (
  environment TEXT NOT NULL,
  digest TEXT NOT NULL,
  key_id TEXT NOT NULL,
  PRIMARY KEY (environment, digest, key_id)
);
CREATE INDEX fleet_release_signatures_by_key ON fleet_release_signatures(environment, key_id);

-- A signature approves a release that is not known yet. One that was withdrawn stays withdrawn.
CREATE TRIGGER fleet_signature_approves
AFTER INSERT ON fleet_release_signatures
BEGIN
  INSERT INTO fleet_releases (environment, digest, state) VALUES (NEW.environment, NEW.digest, 'approved') ON CONFLICT DO NOTHING;
END;

-- Final. A key that is not trusted yet can be revoked too.
CREATE TABLE fleet_revoked_keys (
  environment TEXT NOT NULL,
  key_id TEXT NOT NULL,
  PRIMARY KEY (environment, key_id)
);

-- Revoking a key withdraws, in the same change, every release it signed that no other good key has signed too.
CREATE TRIGGER fleet_revoked_key_withdraws
AFTER INSERT ON fleet_revoked_keys
BEGIN
  UPDATE fleet_releases SET state = 'withdrawn'
   WHERE environment = NEW.environment AND state = 'approved'
     AND digest IN (SELECT digest FROM fleet_release_signatures WHERE environment = NEW.environment AND key_id = NEW.key_id)
     AND digest NOT IN (SELECT digest FROM fleet_release_signatures WHERE environment = NEW.environment
       AND key_id NOT IN (SELECT key_id FROM fleet_revoked_keys WHERE environment = NEW.environment));
END;

-- The bundle a node enrolled with. Without an approved one the node is refused everywhere.
ALTER TABLE fleet_nodes ADD COLUMN release_digest TEXT;
-- Until when a node given up for another tenant counts as being replaced. A new node's first heartbeat clears one.
ALTER TABLE fleet_nodes ADD COLUMN replacement_due_ms INTEGER;
