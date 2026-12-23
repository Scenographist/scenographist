-- Rollback of migrations/0004_evidence_revocations.sql (SCENO-INT-22, #602).
-- Not a migration: wrangler applies only files in migrations/. The owner runs
-- it by hand, after the Worker is rolled back to the #601 version (otherwise
-- every accepted batch that revokes an admission fails on the missing table).
--
-- It runs only while no revocation is recorded. A revocation is terminal, and
-- the view 0002 made does not read this table, so dropping a recorded one
-- could make a revoked admission read as approved again. The DELETE below does
-- nothing on an empty table. On any row the table's own trigger refuses it with
-- "evidence_revocations is append-only", and nothing has been changed: keep
-- 0004, and roll back only the Worker. Never drop the trigger to get past it.
--
-- Then remove the migration's entry so a later apply runs 0004 again:
--   DELETE FROM d1_migrations WHERE name = '0004_evidence_revocations.sql';
-- Dropping the table drops its indexes and triggers with it; the index 0004
-- puts on a 0002 table (ingestion_records) is dropped by name. The view is
-- the one from 0002, unchanged.

DELETE FROM evidence_revocations;

DROP VIEW admission_rights_current;
DROP INDEX evidence_records_lookup;
DROP TABLE evidence_revocations;
CREATE VIEW admission_rights_current AS
SELECT r.record_key AS admission_id,
       r.record_version AS version,
       CASE WHEN count(DISTINCT r.record_digest) = 1 THEN min(r.record_state) ELSE 'conflict' END AS state,
       CASE WHEN count(DISTINCT r.record_digest) = 1 THEN min(r.rights_retrieval) ELSE 'denied' END AS retrieval,
       CASE WHEN count(DISTINCT r.record_digest) = 1 THEN min(r.rights_evaluation) ELSE 'denied' END AS evaluation,
       CASE WHEN count(DISTINCT r.record_digest) = 1 THEN min(r.rights_repair) ELSE 'denied' END AS repair_guidance,
       'denied' AS training
FROM ingestion_records r
WHERE r.kind = 'admission'
  AND r.record_version = (SELECT max(r2.record_version) FROM ingestion_records r2 WHERE r2.kind = 'admission' AND r2.record_key = r.record_key)
GROUP BY r.record_key, r.record_version;
