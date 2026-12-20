-- Rollback of migrations/0002_metadata_outbox.sql (SCENO-INT-20, #600).
-- Not a migration: wrangler applies only files in migrations/, and this
-- folder is outside it. The owner runs it by hand, after the Worker that
-- writes these tables is rolled back to the #599 version (otherwise every
-- batch write fails on the missing tables and answers 503).
--
-- It deletes every row of the tables below: records, lifecycle, events,
-- outbox messages not yet dispatched, and reconciliation findings. Export
-- them first if they are needed. ingestion_batches, the nonces and the kill
-- switch of 0001 are not touched, and no quarantine object is deleted.
--
-- Then remove the migration's entry so a later apply runs 0002 again:
--   DELETE FROM d1_migrations WHERE name = '0002_metadata_outbox.sql';
-- Dropping a table drops its indexes and triggers with it.

DROP TABLE reconciliation_findings;
DROP TABLE outbox;
DROP TABLE batch_lifecycle;
DROP TABLE batch_events;
DROP TABLE batch_state_transitions;
DROP TABLE ingestion_records;
