-- SCENO-INT-19 (#599): owner-only recovery when sceno-intel-keys reaches its
-- 64-row cap (keys-schema.sql). Revoked rows are kept forever by default and
-- count toward the cap; with two identities rotating a few times a year the
-- cap lasts decades, but it is a lifetime cap.
--
-- Run only after review, with
--   wrangler d1 execute sceno-intel-keys --remote --file intelligence-worker/keys-prune.sql
-- and only when no key was revoked in the last 10 minutes (the 330 s replay
-- window plus the 60 s registry cache), so a revoked key is already refused
-- everywhere. A deleted key then answers unknown-key instead of revoked-key
-- (both are the same generic 401). Its key id and public key must still never
-- be reused: that rule now rests on the owner's records.
--
-- The no-delete trigger is dropped, revoked rows are deleted, and the trigger
-- is recreated exactly as keys-schema.sql defines it (a test checks that).
-- Changing any trigger on this table is owner-only and is always a reviewed
-- SQL file like this one.
DROP TRIGGER ingestion_public_keys_no_delete;
DELETE FROM ingestion_public_keys WHERE status = 'revoked';
CREATE TRIGGER ingestion_public_keys_no_delete BEFORE DELETE ON ingestion_public_keys
BEGIN
  SELECT RAISE(ABORT, 'keys are revoked, never deleted');
END;
