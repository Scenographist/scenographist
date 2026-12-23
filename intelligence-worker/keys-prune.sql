-- SCENO-INT-19 (#599): owner-only recovery when sceno-intel-keys reaches its
-- 64-row cap (keys-schema.sql). Revoked rows are kept forever by default and
-- count toward the cap; with two identities rotating a few times a year the
-- cap lasts decades, but it is a lifetime cap.
--
-- Run only after review, remote only, with
--   wrangler d1 execute sceno-intel-keys --remote --file intelligence-worker/keys-prune.sql
-- which applies the file as one unit and rolls it back on failure. A --local
-- run or the sqlite3 CLI does not, so a failure there could leave the
-- no-delete trigger dropped. Run it only when no key was revoked in the last
-- 10 minutes (more than the 330 s nonce retention plus the 60 s registry
-- cache), so a revoked key is already refused everywhere. A deleted key then
-- answers unknown-key instead of revoked-key (both are the same generic 401).
--
-- Each revoked key id and public key is first recorded in
-- revoked_key_tombstones, which the insert trigger checks, so neither is ever
-- reused. Then the no-delete trigger is dropped, revoked rows are deleted,
-- and the trigger is recreated exactly as keys-schema.sql defines it. A test
-- checks that the whole schema is identical before and after.
-- Changing any trigger on this table is owner-only and is always a reviewed
-- SQL file like this one.
INSERT INTO revoked_key_tombstones (key_id, public_key)
SELECT k.key_id, k.public_key FROM ingestion_public_keys k
WHERE k.status = 'revoked'
  AND NOT EXISTS (SELECT 1 FROM revoked_key_tombstones t WHERE t.key_id = k.key_id OR t.public_key = k.public_key);
DROP TRIGGER ingestion_public_keys_no_delete;
DELETE FROM ingestion_public_keys WHERE status = 'revoked';
CREATE TRIGGER ingestion_public_keys_no_delete BEFORE DELETE ON ingestion_public_keys
BEGIN
  SELECT RAISE(ABORT, 'keys are revoked, never deleted');
END;
