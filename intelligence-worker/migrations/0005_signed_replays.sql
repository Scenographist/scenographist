-- SCENO-INT-21 (#601), owner decision of 2026-12-22: replay approvals are
-- signed by the owner. INTEL_DB cannot tell the owner from the Worker, since
-- both write to it; the Worker verifies the signature before it replays
-- (src/approvals.ts). SQLite cannot check a signature, only that one is there
-- and has the right form.
-- Rollback: intelligence-worker/rollback/0005_signed_replays.down.sql.
-- See docs/intelligence/queue-dlq.md, "Owner-approved replay".

-- Ed25519, 64 bytes, base64url without padding: 86 characters.
ALTER TABLE dlq_replays ADD COLUMN signature TEXT
  CHECK (signature IS NULL OR (length(signature) = 86 AND signature NOT GLOB '*[^A-Za-z0-9_-]*'));

CREATE TRIGGER dlq_replays_signed BEFORE INSERT ON dlq_replays
WHEN NEW.signature IS NULL
BEGIN SELECT RAISE(ABORT, 'an approval carries the owner''s signature'); END;

-- Replaces the 0003 trigger of the same name. An approval that was not sent
-- may be corrected (its time, reason and signature together): there is one row
-- per dead letter and none is ever deleted, so without this a mistyped
-- signature, or a new owner key, would block that replay for good. Which dead
-- letter it approves never changes, and once sent_at is set nothing does.
DROP TRIGGER dlq_replays_sent_once;
CREATE TRIGGER dlq_replays_sent_once BEFORE UPDATE ON dlq_replays
WHEN NEW.batch_id IS NOT OLD.batch_id OR NEW.kind IS NOT OLD.kind OR NEW.seq IS NOT OLD.seq
  OR NEW.approved_by IS NOT OLD.approved_by OR OLD.sent_at IS NOT NULL OR NEW.signature IS NULL
  OR (NEW.sent_at IS NOT NULL AND (NEW.approved_at IS NOT OLD.approved_at OR NEW.reason IS NOT OLD.reason OR NEW.signature IS NOT OLD.signature))
BEGIN SELECT RAISE(ABORT, 'an unsent approval may be corrected; sent_at is set once, alone, and nothing changes after it'); END;
