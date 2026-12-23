-- Optional for older callers. Immutable create inputs stay separate from
-- subsequently edited rows/proposal so lost-ack retries never overwrite them.
ALTER TABLE breakdowns ADD COLUMN request_id TEXT;
ALTER TABLE breakdowns ADD COLUMN creation_request TEXT;
CREATE UNIQUE INDEX breakdowns_owner_request ON breakdowns(user_id,request_id) WHERE request_id IS NOT NULL;
