-- #547. When a reservation was made, in Unix seconds. The spend ceiling counts a
-- period, and a reservation that never settled can be found by its age. Null
-- means it was made before this column; the ceiling always counts those.
ALTER TABLE workspace_credit_reservations ADD COLUMN created_at INTEGER
  CHECK (created_at IS NULL OR typeof(created_at) = 'integer');

-- What the provider delivered, even when the account was not charged for it: an
-- image that could not be saved still cost its price. Only the ceiling reads it.
ALTER TABLE workspace_credit_reservations ADD COLUMN incurred_microcredits INTEGER NOT NULL DEFAULT 0
  CHECK (typeof(incurred_microcredits) = 'integer' AND incurred_microcredits BETWEEN 0 AND 9007199254740991);

CREATE INDEX idx_workspace_credit_reservations_created ON workspace_credit_reservations (created_at);
CREATE INDEX idx_workspace_credit_reservations_open ON workspace_credit_reservations (created_at)
  WHERE settlement_event_id IS NULL;
