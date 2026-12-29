-- #1195, #1077, #1198. An append-only record of every credit movement.
--
-- One ledger row per event, with an id that can be used once. Triggers keep
-- everything else in step, so no writer can forget a part of it:
--   credit_ledger    what happened: a grant, a top-up, a settlement, a refund...
--   credit_lots      each amount received, what is left of it, and when it expires
--   credit_postings  which lot each event added to or took from (no lot = debt)
--   wallets          running totals, so a balance never re-reads the history
--
-- Always true: funded - spent = sum(ledger) = sum(lots left) - debt.
--
-- Wallets and reservations no longer reference users: deleting an account keeps
-- its accounting under the account's opaque id and nothing else (#1117).
-- No credits are granted by this migration.

CREATE TABLE credit_reservations_next (
  user_id TEXT NOT NULL,
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 256),
  quote_id TEXT NOT NULL CHECK (length(quote_id) BETWEEN 1 AND 256),
  quote_version TEXT NOT NULL CHECK (length(quote_version) BETWEEN 1 AND 256),
  cap_microcredits INTEGER NOT NULL
    CHECK (typeof(cap_microcredits) = 'integer' AND cap_microcredits BETWEEN 1 AND 9007199254740991),
  settlement_event_id TEXT CHECK (length(settlement_event_id) BETWEEN 1 AND 256),
  settled_microcredits INTEGER
    CHECK (typeof(settled_microcredits) = 'integer' AND settled_microcredits BETWEEN 0 AND cap_microcredits
      OR settled_microcredits IS NULL),
  created_at INTEGER CHECK (created_at IS NULL OR typeof(created_at) = 'integer'),
  incurred_microcredits INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(incurred_microcredits) = 'integer' AND incurred_microcredits BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (user_id, job_id),
  UNIQUE (user_id, settlement_event_id),
  CHECK ((settlement_event_id IS NULL) = (settled_microcredits IS NULL))
) WITHOUT ROWID; -- so that REPLACE cannot reach a row by a hidden id either
INSERT INTO credit_reservations_next
  SELECT user_id, job_id, quote_id, quote_version, cap_microcredits, settlement_event_id, settled_microcredits, created_at, incurred_microcredits
  FROM workspace_credit_reservations;
DROP TABLE workspace_credit_reservations;
ALTER TABLE credit_reservations_next RENAME TO workspace_credit_reservations;

CREATE TABLE credit_wallets_next (
  user_id TEXT PRIMARY KEY,
  -- Everything received, less what expired, was refunded or was taken back.
  funded_microcredits INTEGER NOT NULL
    CHECK (typeof(funded_microcredits) = 'integer' AND funded_microcredits BETWEEN 0 AND 9007199254740991),
  -- Not named like the reservations' column: the Worker before this one joins both
  -- tables without naming them, and its balance would fail as ambiguous.
  spent_microcredits INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(spent_microcredits) = 'integer' AND spent_microcredits BETWEEN 0 AND 9007199254740991),
  -- Credits that were already spent when their payment was refunded.
  debt_microcredits INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(debt_microcredits) = 'integer' AND debt_microcredits BETWEEN 0 AND 9007199254740991)
);
INSERT INTO credit_wallets_next (user_id, funded_microcredits, spent_microcredits)
  SELECT w.user_id, w.funded_microcredits,
    COALESCE((SELECT SUM(r.settled_microcredits) FROM workspace_credit_reservations r WHERE r.user_id = w.user_id), 0)
  FROM workspace_credit_wallets w;
DROP TABLE workspace_credit_wallets;
ALTER TABLE credit_wallets_next RENAME TO workspace_credit_wallets;

CREATE INDEX idx_workspace_credit_reservations_created ON workspace_credit_reservations (created_at);
CREATE INDEX idx_workspace_credit_reservations_open ON workspace_credit_reservations (created_at)
  WHERE settlement_event_id IS NULL;
-- What an account has reserved now, however long its history is (#1196).
CREATE INDEX idx_workspace_credit_reservations_account_open ON workspace_credit_reservations (user_id, created_at, cap_microcredits)
  WHERE settlement_event_id IS NULL;

CREATE TABLE credit_ledger (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
  kind TEXT NOT NULL CHECK (kind IN ('opening', 'signup_grant', 'monthly_grant', 'top_up', 'adjustment', 'restored',
    'settlement', 'release', 'expiry', 'refund', 'dispute_lost')),
  -- Positive adds credits, negative takes them. A release and a refund of
  -- credits that had already expired are recorded at zero.
  microcredits INTEGER NOT NULL CHECK (typeof(microcredits) = 'integer' AND ABS(microcredits) <= 9007199254740991),
  -- The one event this row records: an invoice, a payment, a job. Never reused.
  source_id TEXT NOT NULL UNIQUE CHECK (length(source_id) BETWEEN 1 AND 512),
  -- A debit: the lot it takes from first. A credit's own lot has the credit's source_id.
  lot_id TEXT CHECK (length(lot_id) BETWEEN 1 AND 512),
  job_id TEXT CHECK (length(job_id) BETWEEN 1 AND 256),
  expires_at INTEGER CHECK (expires_at IS NULL OR typeof(expires_at) = 'integer'),
  -- The Stripe payment, and the money it moved in the currency's smallest unit.
  payment_ref TEXT CHECK (length(payment_ref) BETWEEN 1 AND 256),
  payment_amount INTEGER CHECK (payment_amount IS NULL OR typeof(payment_amount) = 'integer' AND payment_amount >= 0),
  payment_currency TEXT CHECK (length(payment_currency) = 3),
  actor_user_id TEXT CHECK (length(actor_user_id) BETWEEN 1 AND 128),
  reason TEXT CHECK (length(reason) BETWEEN 1 AND 500),
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
  CHECK (kind NOT IN ('opening', 'signup_grant', 'monthly_grant', 'top_up', 'restored') OR microcredits > 0),
  CHECK (kind NOT IN ('settlement', 'expiry') OR microcredits < 0),
  CHECK (kind NOT IN ('refund', 'dispute_lost') OR microcredits <= 0),
  CHECK (kind <> 'release' OR microcredits = 0),
  CHECK (kind <> 'adjustment' OR microcredits <> 0),
  CHECK (kind <> 'adjustment' OR (actor_user_id IS NOT NULL AND reason IS NOT NULL))
);
CREATE INDEX idx_credit_ledger_user ON credit_ledger (user_id, seq);
CREATE INDEX idx_credit_ledger_lot ON credit_ledger (lot_id) WHERE lot_id IS NOT NULL;

CREATE TABLE credit_lots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  granted_microcredits INTEGER NOT NULL CHECK (granted_microcredits > 0),
  remaining_microcredits INTEGER NOT NULL DEFAULT 0
    CHECK (remaining_microcredits BETWEEN 0 AND granted_microcredits),
  expires_at INTEGER,
  payment_ref TEXT,
  payment_amount INTEGER,
  payment_currency TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_credit_lots_left ON credit_lots (user_id, expires_at) WHERE remaining_microcredits > 0;
CREATE INDEX idx_credit_lots_payment ON credit_lots (payment_ref) WHERE payment_ref IS NOT NULL;

CREATE TABLE credit_postings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ledger_seq INTEGER NOT NULL REFERENCES credit_ledger(seq),
  user_id TEXT NOT NULL,
  lot_id TEXT REFERENCES credit_lots(id),
  microcredits INTEGER NOT NULL CHECK (typeof(microcredits) = 'integer' AND microcredits <> 0)
);
CREATE INDEX idx_credit_postings_ledger ON credit_postings (ledger_seq);
CREATE INDEX idx_credit_postings_lot ON credit_postings (lot_id) WHERE lot_id IS NOT NULL;

-- A dispute the bank has not decided stops new paid work (#1198).
CREATE TABLE credit_disputes (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 256),
  user_id TEXT NOT NULL,
  payment_ref TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'won', 'lost')),
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  CHECK ((status = 'open') = (closed_at IS NULL))
) WITHOUT ROWID;
CREATE INDEX idx_credit_disputes_open ON credit_disputes (user_id) WHERE status = 'open';

-- Wallets that exist already get an opening row, and their past charges.
-- The triggers below do not exist yet, so the totals above are not counted twice.
-- A wallet with less than was charged to it stops the migration, and nothing changes.
INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, created_at)
  SELECT user_id, 'opening', funded_microcredits, 'opening:' || user_id, unixepoch()
  FROM workspace_credit_wallets WHERE funded_microcredits > 0;
INSERT INTO credit_lots (id, user_id, origin, granted_microcredits, remaining_microcredits, created_at)
  SELECT 'opening:' || user_id, user_id, 'opening', funded_microcredits, funded_microcredits - spent_microcredits, unixepoch()
  FROM workspace_credit_wallets WHERE funded_microcredits > 0;
INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, job_id, created_at)
  SELECT user_id, IIF(settled_microcredits = 0, 'release', 'settlement'), -settled_microcredits,
    'job:' || user_id || ':' || job_id, job_id, COALESCE(created_at, unixepoch())
  FROM workspace_credit_reservations WHERE settlement_event_id IS NOT NULL;
INSERT INTO credit_postings (ledger_seq, user_id, lot_id, microcredits)
  SELECT seq, user_id, 'opening:' || user_id, microcredits FROM credit_ledger WHERE microcredits <> 0;

CREATE TRIGGER credit_postings_apply AFTER INSERT ON credit_postings
BEGIN
  UPDATE credit_lots SET remaining_microcredits = remaining_microcredits + NEW.microcredits WHERE id = NEW.lot_id;
  UPDATE workspace_credit_wallets SET debt_microcredits = debt_microcredits - NEW.microcredits
    WHERE NEW.lot_id IS NULL AND user_id = NEW.user_id;
END;

CREATE TRIGGER credit_ledger_apply AFTER INSERT ON credit_ledger
BEGIN
  INSERT INTO workspace_credit_wallets (user_id, funded_microcredits)
    SELECT NEW.user_id, 0 WHERE NOT EXISTS (SELECT 1 FROM workspace_credit_wallets WHERE user_id = NEW.user_id);
  UPDATE workspace_credit_wallets SET
      funded_microcredits = funded_microcredits + IIF(NEW.kind = 'settlement', 0, NEW.microcredits),
      spent_microcredits = spent_microcredits - IIF(NEW.kind = 'settlement', NEW.microcredits, 0)
    WHERE user_id = NEW.user_id;

  -- A credit pays any debt first; the rest is a new lot.
  INSERT INTO credit_lots (id, user_id, origin, granted_microcredits, expires_at, payment_ref, payment_amount, payment_currency, created_at)
    SELECT NEW.source_id, NEW.user_id, NEW.kind, NEW.microcredits, NEW.expires_at, NEW.payment_ref, NEW.payment_amount, NEW.payment_currency, NEW.created_at
    WHERE NEW.microcredits > 0;
  INSERT INTO credit_postings (ledger_seq, user_id, lot_id, microcredits)
    SELECT NEW.seq, NEW.user_id, NULL, MIN(debt_microcredits, NEW.microcredits)
    FROM workspace_credit_wallets WHERE NEW.microcredits > 0 AND user_id = NEW.user_id AND debt_microcredits > 0;
  INSERT INTO credit_postings (ledger_seq, user_id, lot_id, microcredits)
    SELECT NEW.seq, NEW.user_id, NEW.source_id, left_over FROM (
      SELECT NEW.microcredits - COALESCE((SELECT SUM(microcredits) FROM credit_postings WHERE ledger_seq = NEW.seq), 0) AS left_over
    ) WHERE NEW.microcredits > 0 AND left_over > 0;

  -- A debit takes from its own lot first, then from the lot that expires
  -- soonest, then the oldest. What no lot can cover becomes debt.
  INSERT INTO credit_postings (ledger_seq, user_id, lot_id, microcredits)
    SELECT NEW.seq, NEW.user_id, id, -MIN(remaining, -NEW.microcredits - earlier) FROM (
      SELECT id, remaining_microcredits AS remaining,
        SUM(remaining_microcredits) OVER (
          ORDER BY id IS NOT NEW.lot_id, expires_at IS NULL, expires_at, created_at, id
          ROWS UNBOUNDED PRECEDING) - remaining_microcredits AS earlier
      FROM credit_lots WHERE user_id = NEW.user_id AND remaining_microcredits > 0
    ) WHERE NEW.microcredits < 0 AND earlier < -NEW.microcredits;
  INSERT INTO credit_postings (ledger_seq, user_id, lot_id, microcredits)
    SELECT NEW.seq, NEW.user_id, NULL, uncovered FROM (
      SELECT NEW.microcredits - COALESCE((SELECT SUM(microcredits) FROM credit_postings WHERE ledger_seq = NEW.seq), 0) AS uncovered
    ) WHERE NEW.microcredits < 0 AND uncovered < 0;
END;

-- Every settlement, whoever makes it, is a ledger row in the same transaction.
CREATE TRIGGER credit_reservation_settled AFTER UPDATE OF settlement_event_id ON workspace_credit_reservations
WHEN OLD.settlement_event_id IS NULL AND NEW.settlement_event_id IS NOT NULL
BEGIN
  INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, job_id, created_at)
    VALUES (NEW.user_id, IIF(NEW.settled_microcredits = 0, 'release', 'settlement'), -NEW.settled_microcredits,
      'job:' || NEW.user_id || ':' || NEW.job_id, NEW.job_id, unixepoch());
END;

-- The record cannot be rewritten. REPLACE deletes without firing a delete
-- trigger, so a write that would need it is refused as well.
CREATE TRIGGER credit_reservation_final BEFORE UPDATE ON workspace_credit_reservations
WHEN OLD.settlement_event_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a settled reservation cannot change');
END;
-- What was agreed stays as it was, and one settlement belongs to one reservation.
CREATE TRIGGER credit_reservation_agreed BEFORE UPDATE ON workspace_credit_reservations
WHEN NEW.user_id <> OLD.user_id OR NEW.job_id <> OLD.job_id OR NEW.quote_id <> OLD.quote_id
  OR NEW.quote_version <> OLD.quote_version OR NEW.cap_microcredits <> OLD.cap_microcredits
  OR NEW.created_at IS NOT OLD.created_at -- it decides which expired credits the reservation keeps
  OR EXISTS (SELECT 1 FROM workspace_credit_reservations
    WHERE user_id = NEW.user_id AND settlement_event_id = NEW.settlement_event_id AND job_id <> OLD.job_id)
BEGIN
  SELECT RAISE(ABORT, 'the terms of a reservation cannot change');
END;
-- A new reservation is open, so that its settlement writes a ledger row.
CREATE TRIGGER credit_reservation_starts_open BEFORE INSERT ON workspace_credit_reservations
WHEN NEW.settlement_event_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a reservation cannot start settled');
END;
-- This fires before ON CONFLICT DO NOTHING is considered, so a repeat is skipped, not an error.
CREATE TRIGGER credit_reservation_once BEFORE INSERT ON workspace_credit_reservations
WHEN EXISTS (SELECT 1 FROM workspace_credit_reservations WHERE user_id = NEW.user_id AND job_id = NEW.job_id)
BEGIN
  SELECT RAISE(IGNORE);
END;
CREATE TRIGGER credit_reservations_no_delete BEFORE DELETE ON workspace_credit_reservations
BEGIN
  SELECT RAISE(ABORT, 'credit reservations are permanent');
END;
CREATE TRIGGER credit_ledger_no_update BEFORE UPDATE ON credit_ledger
BEGIN
  SELECT RAISE(ABORT, 'the credit ledger is append-only');
END;
CREATE TRIGGER credit_ledger_no_delete BEFORE DELETE ON credit_ledger
BEGIN
  SELECT RAISE(ABORT, 'the credit ledger is append-only');
END;
CREATE TRIGGER credit_ledger_no_replace BEFORE INSERT ON credit_ledger
WHEN EXISTS (SELECT 1 FROM credit_ledger WHERE seq = NEW.seq OR source_id = NEW.source_id)
BEGIN
  SELECT RAISE(ABORT, 'the credit ledger is append-only');
END;
CREATE TRIGGER credit_postings_no_update BEFORE UPDATE ON credit_postings
BEGIN
  SELECT RAISE(ABORT, 'the credit ledger is append-only');
END;
CREATE TRIGGER credit_postings_no_delete BEFORE DELETE ON credit_postings
BEGIN
  SELECT RAISE(ABORT, 'the credit ledger is append-only');
END;
CREATE TRIGGER credit_postings_no_replace BEFORE INSERT ON credit_postings
WHEN EXISTS (SELECT 1 FROM credit_postings WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'the credit ledger is append-only');
END;

-- A dispute is decided once. Nothing else about it changes, because an open one
-- is what stops new paid work.
CREATE TRIGGER credit_disputes_decided_once BEFORE UPDATE ON credit_disputes
WHEN OLD.status <> 'open' OR NEW.status = 'open' OR NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id
  OR NEW.payment_ref <> OLD.payment_ref OR NEW.opened_at <> OLD.opened_at
BEGIN
  SELECT RAISE(ABORT, 'a dispute only changes when it is decided');
END;
CREATE TRIGGER credit_disputes_no_delete BEFORE DELETE ON credit_disputes
BEGIN
  SELECT RAISE(ABORT, 'disputes are permanent');
END;
CREATE TRIGGER credit_disputes_no_replace BEFORE INSERT ON credit_disputes
WHEN EXISTS (SELECT 1 FROM credit_disputes WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'disputes are permanent');
END;
