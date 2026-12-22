-- SCENO-INT-22 (#602). Terminal subject revocations derived from accepted reviewer admissions.
-- The original signed admission is archived as evidence. A verified restore can
-- carry forward a newer tombstone even if its admission is outside the old snapshot.
CREATE TABLE evidence_revocations (
  batch_id       TEXT    NOT NULL CHECK (length(batch_id) = 64 AND batch_id NOT GLOB '*[^0-9a-f]*'),
  line          INTEGER NOT NULL CHECK (line >= 1),
  admission_id  TEXT    NOT NULL CHECK (length(admission_id) = 36 AND substr(admission_id, 1, 4) = 'adm_' AND substr(admission_id, 5) NOT GLOB '*[^0-9a-f]*'),
  repository    TEXT    NOT NULL CHECK (repository = lower(repository) AND instr(repository, '/') > 1),
  subject_kind   TEXT    NOT NULL CHECK (subject_kind IN ('test-events', 'browser-receipt', 'manifest', 'domain-receipt', 'repair')),
  subject_digest TEXT    NOT NULL CHECK (length(subject_digest) = 64 AND subject_digest NOT GLOB '*[^0-9a-f]*'),
  observed_at    TEXT    NOT NULL,
  PRIMARY KEY (batch_id, line)
) WITHOUT ROWID;

CREATE INDEX evidence_revocations_admission ON evidence_revocations (admission_id);
CREATE INDEX evidence_revocations_subject ON evidence_revocations (repository, subject_kind, subject_digest);
CREATE INDEX evidence_records_lookup ON ingestion_records (lower(repository), kind, record_digest);

CREATE TRIGGER evidence_revocations_no_replace BEFORE INSERT ON evidence_revocations
WHEN EXISTS (SELECT 1 FROM evidence_revocations r WHERE r.batch_id = NEW.batch_id AND r.line = NEW.line)
BEGIN SELECT RAISE(ABORT, 'evidence_revocations is append-only'); END;

CREATE TRIGGER evidence_revocations_no_update BEFORE UPDATE ON evidence_revocations
BEGIN SELECT RAISE(ABORT, 'evidence_revocations is append-only'); END;

CREATE TRIGGER evidence_revocations_no_delete BEFORE DELETE ON evidence_revocations
BEGIN SELECT RAISE(ABORT, 'evidence_revocations is append-only'); END;


-- The latest signed revocation also denies a historical approved row after
-- restoration. The older admission and its history remain available for audit.
DROP VIEW admission_rights_current;
CREATE VIEW admission_rights_current AS
WITH latest AS (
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
GROUP BY r.record_key, r.record_version
)
SELECT a.admission_id,
       CASE WHEN v.admission_id IS NOT NULL THEN 3 ELSE a.version END AS version,
       CASE WHEN v.admission_id IS NOT NULL THEN 'revoked' ELSE a.state END AS state,
       CASE WHEN v.admission_id IS NOT NULL THEN 'denied' ELSE a.retrieval END AS retrieval,
       CASE WHEN v.admission_id IS NOT NULL THEN 'denied' ELSE a.evaluation END AS evaluation,
       CASE WHEN v.admission_id IS NOT NULL THEN 'denied' ELSE a.repair_guidance END AS repair_guidance,
       a.training
FROM latest a
LEFT JOIN (SELECT DISTINCT admission_id FROM evidence_revocations) v ON v.admission_id = a.admission_id;
