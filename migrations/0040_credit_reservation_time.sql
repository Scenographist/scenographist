-- #547. When a reservation was made, in Unix seconds. The spend ceiling counts a
-- period, and a reservation that never settled can be found by its age. Null
-- means it was made before this column; the ceiling always counts those.
ALTER TABLE workspace_credit_reservations ADD COLUMN created_at INTEGER
  CHECK (created_at IS NULL OR typeof(created_at) = 'integer');

CREATE INDEX idx_workspace_credit_reservations_created ON workspace_credit_reservations (created_at);
CREATE INDEX idx_workspace_credit_reservations_open ON workspace_credit_reservations (created_at)
  WHERE settlement_event_id IS NULL;
