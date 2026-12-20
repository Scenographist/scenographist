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
