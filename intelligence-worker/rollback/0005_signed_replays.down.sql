-- Rollback of migrations/0005_signed_replays.sql (SCENO-INT-21, #601).
-- Not a migration: wrangler applies only files in migrations/. The owner runs
-- it by hand, after the Worker is rolled back to a version before signed
-- approvals (that version replays on any approval row, signed or not) and
-- before rolling back 0003.
--
-- It deletes every signature. Export dlq_replays first if they are needed.
-- WARNING: an unsent approval the Worker had refused is an ordinary approval
-- again to the older Worker, which will replay it. Check them first:
--   SELECT * FROM dlq_replays WHERE sent_at IS NULL;
--
-- Then remove the migration's entry so a later apply runs 0005 again:
--   DELETE FROM d1_migrations WHERE name = '0005_signed_replays.sql';

DROP TRIGGER dlq_replays_signed;
DROP TRIGGER dlq_replays_sent_once;
ALTER TABLE dlq_replays DROP COLUMN signature;
-- The 0003 trigger, unchanged.
CREATE TRIGGER dlq_replays_sent_once BEFORE UPDATE ON dlq_replays
WHEN NEW.batch_id IS NOT OLD.batch_id OR NEW.kind IS NOT OLD.kind OR NEW.seq IS NOT OLD.seq
  OR NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_at IS NOT OLD.approved_at OR NEW.reason IS NOT OLD.reason
  OR OLD.sent_at IS NOT NULL OR NEW.sent_at IS NULL
BEGIN SELECT RAISE(ABORT, 'only sent_at may be set, once'); END;
