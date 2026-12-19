-- SCENO-INT-19 (#599): the public key registry table in sceno-intel-keys
-- (binding INTEL_KEYS), resource plan publicKeyRegistry.
--
-- Not a Worker migration: the Worker only ever SELECTs from this database
-- (readOnlyD1). The owner creates the table and writes every row in the D1
-- console after an interactive sign-in (authority rule R-19). A key id is
-- never reused; a revoked key stays listed with status 'revoked'. Public keys
-- are configuration, not secrets: base64url of the 32 raw Ed25519 bytes.
CREATE TABLE ingestion_public_keys (
  key_id     TEXT NOT NULL PRIMARY KEY CHECK (key_id GLOB '[a-z][a-z0-9-]*' AND length(key_id) BETWEEN 3 AND 64),
  identity   TEXT NOT NULL CHECK (identity IN ('collector', 'reviewer')),
  algorithm  TEXT NOT NULL CHECK (algorithm = 'Ed25519'),
  public_key TEXT NOT NULL UNIQUE CHECK (length(public_key) = 43),
  status     TEXT NOT NULL CHECK (status IN ('active', 'revoked'))
) WITHOUT ROWID;
