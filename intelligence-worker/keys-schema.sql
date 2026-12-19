-- SCENO-INT-19 (#599): the public key registry table in sceno-intel-keys
-- (binding INTEL_KEYS), resource plan publicKeyRegistry.
--
-- Not a Worker migration: the Worker only ever SELECTs from this database
-- (readOnlyD1). The owner creates the table and writes every row in the D1
-- console after an interactive sign-in (authority rule R-19). A key id is
-- never reused; a revoked key stays listed with status 'revoked'. Public keys
-- are configuration, not secrets: base64url of the 32 raw Ed25519 bytes
-- (43 characters; the last carries 4 bits, so only 16 characters are canonical).
-- The CHECKs and triggers carry the rules of
-- schemas/intelligence/ingestion-public-keys.schema.json and prepareRegistry
-- (text only, no NUL, patterns, at most 64 rows, at most 2 active keys per
-- identity = maxActiveKeysPerIdentity), because one row the Worker refuses
-- makes it refuse the whole registry for up to 60 s, the reviewer's
-- kill-switch key included. In a rotation, revoke the old key before adding a
-- third. Only status may change, and only from active to revoked: a revoked
-- key never comes back, and a key id never points at other key material.
-- Rows are never deleted, and an insert that collides with an existing key id
-- or public key is refused before conflict resolution, so INSERT OR REPLACE
-- cannot remove a revoked row either. keys-prune.sql (owner-only, reviewed)
-- may delete revoked rows when the 64-row lifetime cap is reached; it first
-- records each one in revoked_key_tombstones, which the insert trigger also
-- checks, so a pruned key id or public key is still never reused. Apply with
-- `wrangler d1 execute sceno-intel-keys --remote --file keys-schema.sql` (the
-- trigger bodies need a client that sends BEGIN … END whole).
CREATE TABLE ingestion_public_keys (
  key_id     TEXT NOT NULL PRIMARY KEY CHECK (typeof(key_id) = 'text' AND instr(key_id, char(0)) = 0 AND length(key_id) BETWEEN 3 AND 64 AND key_id GLOB '[a-z]*' AND key_id NOT GLOB '*[^a-z0-9-]*'),
  identity   TEXT NOT NULL CHECK (typeof(identity) = 'text' AND identity IN ('collector', 'reviewer')),
  algorithm  TEXT NOT NULL CHECK (algorithm = 'Ed25519'),
  public_key TEXT NOT NULL UNIQUE CHECK (typeof(public_key) = 'text' AND instr(public_key, char(0)) = 0 AND length(public_key) = 43 AND public_key NOT GLOB '*[^A-Za-z0-9_-]*' AND substr(public_key, 43, 1) GLOB '[AEIMQUYcgkosw048]'),
  status     TEXT NOT NULL CHECK (status IN ('active', 'revoked'))
) WITHOUT ROWID;

-- Key ids and public keys of revoked keys removed by keys-prune.sql. Never
-- updated or deleted; not counted in the 64-row cap; not read by the Worker.
CREATE TABLE revoked_key_tombstones (
  key_id     TEXT NOT NULL PRIMARY KEY,
  public_key TEXT NOT NULL UNIQUE
) WITHOUT ROWID;

-- Refused before conflict resolution, so INSERT OR REPLACE cannot overwrite
-- (and so delete) a tombstone either.
CREATE TRIGGER revoked_key_tombstones_no_reuse BEFORE INSERT ON revoked_key_tombstones
BEGIN
  SELECT RAISE(ABORT, 'tombstones are never replaced')
  WHERE EXISTS (SELECT 1 FROM revoked_key_tombstones WHERE key_id = NEW.key_id OR public_key = NEW.public_key);
END;

CREATE TRIGGER revoked_key_tombstones_no_update BEFORE UPDATE ON revoked_key_tombstones
BEGIN
  SELECT RAISE(ABORT, 'tombstones are never changed');
END;

CREATE TRIGGER revoked_key_tombstones_no_delete BEFORE DELETE ON revoked_key_tombstones
BEGIN
  SELECT RAISE(ABORT, 'tombstones are never deleted');
END;

CREATE TRIGGER ingestion_public_keys_limits_insert BEFORE INSERT ON ingestion_public_keys
BEGIN
  SELECT RAISE(ABORT, 'a key id or public key is never reused')
  WHERE EXISTS (SELECT 1 FROM ingestion_public_keys WHERE key_id = NEW.key_id OR public_key = NEW.public_key)
     OR EXISTS (SELECT 1 FROM revoked_key_tombstones WHERE key_id = NEW.key_id OR public_key = NEW.public_key);
  SELECT RAISE(ABORT, 'at most 64 keys') WHERE (SELECT count(*) FROM ingestion_public_keys) >= 64;
  SELECT RAISE(ABORT, 'at most 2 active keys per identity: revoke one first')
  WHERE NEW.status = 'active' AND (SELECT count(*) FROM ingestion_public_keys WHERE identity = NEW.identity AND status = 'active') >= 2;
END;

CREATE TRIGGER ingestion_public_keys_limits_update BEFORE UPDATE ON ingestion_public_keys
BEGIN
  SELECT RAISE(ABORT, 'only status may change')
  WHERE NEW.key_id IS NOT OLD.key_id OR NEW.identity IS NOT OLD.identity OR NEW.algorithm IS NOT OLD.algorithm OR NEW.public_key IS NOT OLD.public_key;
  SELECT RAISE(ABORT, 'a revoked key is never reactivated') WHERE OLD.status = 'revoked' AND NEW.status IS NOT 'revoked';
  SELECT RAISE(ABORT, 'at most 2 active keys per identity: revoke one first')
  WHERE NEW.status = 'active'
    AND (SELECT count(*) FROM ingestion_public_keys WHERE identity = NEW.identity AND status = 'active' AND key_id <> OLD.key_id) >= 2;
END;

CREATE TRIGGER ingestion_public_keys_no_delete BEFORE DELETE ON ingestion_public_keys
BEGIN
  SELECT RAISE(ABORT, 'keys are revoked, never deleted');
END;
