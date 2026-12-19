-- SCENO-INT-19 (#599): the public key registry table in sceno-intel-keys
-- (binding INTEL_KEYS), resource plan publicKeyRegistry.
--
-- Not a Worker migration: the Worker only ever SELECTs from this database
-- (readOnlyD1). The owner creates the table and writes every row in the D1
-- console after an interactive sign-in (authority rule R-19). A key id is
-- never reused; a revoked key stays listed with status 'revoked'. Public keys
-- are configuration, not secrets: base64url of the 32 raw Ed25519 bytes
-- (43 characters; the last carries 4 bits, so only 16 characters are canonical).
-- The CHECKs match schemas/intelligence/ingestion-public-keys.schema.json,
-- so a row the Worker would refuse (which makes it refuse the whole registry,
-- the reviewer's kill-switch key included) cannot be written.
CREATE TABLE ingestion_public_keys (
  key_id     TEXT NOT NULL PRIMARY KEY CHECK (length(key_id) BETWEEN 3 AND 64 AND key_id GLOB '[a-z]*' AND key_id NOT GLOB '*[^a-z0-9-]*'),
  identity   TEXT NOT NULL CHECK (identity IN ('collector', 'reviewer')),
  algorithm  TEXT NOT NULL CHECK (algorithm = 'Ed25519'),
  public_key TEXT NOT NULL UNIQUE CHECK (length(public_key) = 43 AND public_key NOT GLOB '*[^A-Za-z0-9_-]*' AND substr(public_key, 43, 1) GLOB '[AEIMQUYcgkosw048]'),
  status     TEXT NOT NULL CHECK (status IN ('active', 'revoked'))
) WITHOUT ROWID;
