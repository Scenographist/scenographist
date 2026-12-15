-- #360. No funded wallet is provisioned by this migration.
CREATE TABLE workspace_credit_wallets (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  funded_microcredits INTEGER NOT NULL
    CHECK (typeof(funded_microcredits) = 'integer' AND funded_microcredits BETWEEN 0 AND 9007199254740991)
);

CREATE TABLE workspace_credit_reservations (
  user_id TEXT NOT NULL REFERENCES workspace_credit_wallets(user_id) ON DELETE CASCADE,
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 256),
  quote_id TEXT NOT NULL CHECK (length(quote_id) BETWEEN 1 AND 256),
  quote_version TEXT NOT NULL CHECK (length(quote_version) BETWEEN 1 AND 256),
  cap_microcredits INTEGER NOT NULL
    CHECK (typeof(cap_microcredits) = 'integer' AND cap_microcredits BETWEEN 1 AND 9007199254740991),
  settlement_event_id TEXT CHECK (length(settlement_event_id) BETWEEN 1 AND 256),
  settled_microcredits INTEGER
    CHECK (typeof(settled_microcredits) = 'integer' AND settled_microcredits BETWEEN 0 AND cap_microcredits
      OR settled_microcredits IS NULL),
  PRIMARY KEY (user_id, job_id),
  UNIQUE (user_id, settlement_event_id),
  CHECK ((settlement_event_id IS NULL) = (settled_microcredits IS NULL))
);
