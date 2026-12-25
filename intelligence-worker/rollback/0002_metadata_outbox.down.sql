-- Rollback of migrations/0002_metadata_outbox.sql (SCENO-INT-20, #600).
-- Not a migration: wrangler applies only files in migrations/, and this
-- folder is outside it. The owner runs it by hand, after the Worker that
-- writes these tables is rolled back to the #599 version (otherwise every
-- batch write fails on the missing tables and answers 503).
--
-- It deletes every row of the tables below: records, lifecycle, events, all
-- outbox messages (dispatched or not) and reconciliation findings. That is
-- the processing history: after a later re-apply every kept batch starts
-- again as validated or rejected, and reconciliation queues every validated
-- one again, processed or not. Export these tables first, and restore them
-- instead of relying on the re-apply, on any database that processed
-- batches. ingestion_batches rows, the nonces and the kill switch of 0001
-- are kept (0001 rows become mutable again, as before 0002), and no
-- quarantine object is deleted.
--
-- Then remove the migration's entry so a later apply runs 0002 again:
--   DELETE FROM d1_migrations WHERE name = '0002_metadata_outbox.sql';
-- Dropping a table drops its indexes and triggers with it.
--
-- Roll back 0004 first. 0004 replaced the admission_rights_current view with
-- one that honours evidence_revocations. Re-applying 0002 under it would bring
-- back the older view, which ignores them, while 0004 still counts as applied.
-- While 0004 is applied its table exists, so the next statement fails with
-- "table evidence_revocations already exists", and nothing has been changed.

CREATE TABLE evidence_revocations (roll_back_0004_first);
DROP TABLE evidence_revocations;

-- Roll back 0003 next, for the same reason. 0003 put a trigger on
-- batch_lifecycle (batch_lifecycle_replay_approved): a dead-lettered batch is
-- queued again only with an owner approval. Dropping batch_lifecycle drops it,
-- and re-applying 0002 does not bring it back while 0003 counts as applied.
-- While 0003 is applied this fails with "table dlq_replays already exists",
-- and nothing has been changed.

CREATE TABLE dlq_replays (roll_back_0003_first);
DROP TABLE dlq_replays;

DROP TRIGGER ingestion_batches_no_replace;
DROP TRIGGER ingestion_batches_no_update;
DROP TRIGGER ingestion_batches_no_delete;
DROP VIEW admission_rights_current;
DROP TABLE reconcile_state;
DROP TABLE reconciliation_findings;
DROP TABLE outbox;
DROP TABLE batch_lifecycle;
DROP TABLE batch_events;
DROP TABLE batch_state_transitions;
DROP TABLE ingestion_records;
