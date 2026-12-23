-- Rollback of migrations/0003_queue_dlq.sql (SCENO-INT-21, #601).
-- Not a migration: wrangler applies only files in migrations/. The owner runs
-- it by hand, after the Worker is rolled back to the #600 version and the
-- queue consumer is removed or its delivery paused (otherwise every delivery
-- fails on the missing tables and is retried into the dead-letter queue).
--
-- It deletes the dead-letter reasons, every replay approval (sent or not)
-- and the status row. Batches keep their lifecycle state and events (0002):
-- a dead-lettered batch stays dead-lettered, and replaying it needs 0003
-- again and a new approval. Export the tables first if they are needed.
--
-- Roll back 0005 first (0005_signed_replays.down.sql). The first statement
-- fails while its column is there, before anything is dropped: otherwise a
-- later apply of 0003 would leave the table without 0005's signature rules.
--
-- Then remove the migration's entry so a later apply runs 0003 again:
--   DELETE FROM d1_migrations WHERE name = '0003_queue_dlq.sql';
-- Dropping a table drops its indexes and triggers with it; the one trigger
-- 0003 puts on a 0002 table (batch_lifecycle) is dropped by name first.

ALTER TABLE dlq_replays ADD COLUMN signature TEXT;
DROP TRIGGER batch_lifecycle_replay_approved;
DROP TABLE dlq_status;
DROP TABLE dlq_replays;
DROP TABLE batch_dead_letters;
