# Batch metadata, outbox and reconciliation (SCENO-INT-20, #600)

This page covers what INTEL_DB (`sceno-intel-metadata`) records about each
accepted batch, and how a batch is handed to processing without losing it or
sending it twice. It also covers how partial writes are found and repaired.
Everything here runs locally, on emulated bindings. Nothing is provisioned or
deployed.

**Files**

- Schema: `intelligence-worker/migrations/0002_metadata_outbox.sql`
- Code: `intelligence-worker/src/metadata.ts`
- Ingest write: `src/ingest.ts`, step 6
- Daily run: `src/index.ts`, `scheduled`
- Tests: `intelligence-worker/test/metadata.test.ts`
- Rollback: `intelligence-worker/rollback/0002_metadata_outbox.down.sql`

**Related issues.** The ingestion API is #599
([ingestion.md](ingestion.md)). The queue and the dead-letter queue are #601.
Verified objects and retention are #602.

## Contract

- **Version.** `sceno.intelligence.outbox/v1` (`OUTBOX_CONTRACT`) versions
  both the outbox message and the metadata layout. A change to either is a new
  migration and a new contract version.
- **Outbox message.** Typed as `OutboxMessage` in `metadata.ts`:

  ```json
  {
    "contract": "sceno.intelligence.outbox/v1",
    "messageId": "process-batch:<batchId>:<kind>",
    "topic": "process-batch",
    "batchId": "<64 hex>",
    "kind": "<kind>",
    "quarantineKey": "batches/<kind>/<batchId>.jsonl",
    "recordCount": 1
  }
  ```

  The message is built in SQL from the batch row alone, so the ingest write
  and reconciliation produce the same bytes (tested). `messageId` is the
  consumer's deduplication key (#601).

## Ids

| Id | Value | Unique by |
|---|---|---|
| Batch | `batch_id` = SHA-256 of the body bytes, with `kind` | Primary key of `ingestion_batches` (#599) |
| Record | `(batch_id, kind, line)`. `record_digest` = `recordDigest` (#583): SHA-256 of the record's canonical JSON | Primary key of `ingestion_records` |
| Event | `event_id` = `<batch_id>:<kind>:<seq>` | Primary key of `batch_events`, plus `UNIQUE (batch_id, kind, seq)` |
| Outbox message | `message_id` = `process-batch:<batch_id>:<kind>` | Primary key, plus `UNIQUE (batch_id, kind, topic)` |
| Finding | `finding_id` = `<code>:<subject>` | Primary key of `reconciliation_findings` |

## Provenance and rights

Each record of a validated batch gets one `ingestion_records` row. The row
keeps two kinds of provenance apart:

- **What the record claims:** `schema`, `repository`, `tested_sha`, the run
  (`run_id`, `run_attempt`; for a manifest, its workflow run) and
  `record_key`. `record_key` is:
  - the admission or repair id;
  - `generation-<n>` for a generation;
  - `<runId>.<attempt>.<job>` for a manifest;
  - NULL for the other kinds.
- **What the ingestion API saw:** `key_id`, `identity` (`collector` or
  `reviewer`) and `received_at`.

**Rights** apply to admissions and generations only. They are copied from
the record's `rights` block into four columns:

- `rights_retrieval`
- `rights_evaluation`
- `rights_repair`
- `rights_training`

All four are set, or none is, and `rights_training` can only be `denied`.
CHECK constraints enforce both rules. The code also stores no rights rather
than trusting a malformed block, though the #583 schema refuses such a block
before this point. Evidence kinds carry no rights: an admission grants them
(#615).

Fields read from a record that has already been validated are stored only
with their declared type. Any other value is stored as NULL, never as text.
Records are append-only: triggers refuse UPDATE and DELETE.

## State machine

`batch_lifecycle` holds one row per batch:

- the current `state`;
- `seq`, which counts transitions from 0;
- `updated_at`.

The allowed transitions are seeded in `batch_state_transitions`. That table
is closed: triggers refuse insert, update and delete, so a new transition
needs a new migration.

| From | To | Who |
|---|---|---|
| `validated` | `queued` | #601, when the outbox message is sent |
| `queued` | `processed` | #601 consumer |
| `queued` | `dead-lettered` | #601, after every retry failed |
| `dead-lettered` | `queued` | #601, a replay the owner approved |

**Final states:** `rejected` and `processed`. A kill-switch batch stays
`validated`: it was acted on when it was posted and is never queued.

**Rules the triggers enforce:**

- A row starts at `seq` 0, in the state of its `ingestion_batches` row.
- An update must follow one transition and add exactly 1 to `seq`.
  `transitionBatch` updates `WHERE state = from AND seq = n`. Of two writers
  that read the same state, only one moves the batch; the other gets `false`
  (tested).
- `batch_id` and `kind` never change, and rows are never deleted.

Every row insert and every step writes a `batch_events` row by trigger. That
table is append-only.

## One transaction per batch

`recordBatch` writes all of the following in one D1 `batch()` call. D1 runs
it as one transaction, and the emulation runs it as BEGIN/COMMIT with ROLLBACK
on any error.

1. The `ingestion_batches` row (#599). It is conditional on the kill switch
   being released, except for kind kill-switch, and on no row for
   `(batch_id, kind)` already existing.
2. The records, for a validated batch only. They are written in chunks of at
   most 512 KiB of JSON each, read with `json_each`, so no bound value nears
   D1's 2 MB limit. A 1 MiB body splits into a few statements of the same
   transaction.
3. The lifecycle row. Its first event follows by trigger.
4. The outbox message, for a validated batch other than kill-switch.

Statements 2 to 4 select from the stored batch row, not from the request:

- **No row inserted.** If statement 1 inserted nothing because the switch was
  engaged, statements 2 to 4 write nothing.
- **Row already there.** If a row already existed, they hit their primary keys
  and change nothing. A validated input over a stored rejected row writes no
  record and no message (tested).

**Outbox rules (triggers):**

- A message is only for a validated batch.
- `payload`, `message_id`, `batch_id`, `kind`, `topic` and `created_at` never
  change.
- `dispatched_at` is set once and never cleared.
- `attempts` only grows.
- Messages are never deleted.

`pendingOutbox(db, limit)` lists undispatched messages, oldest first, for
#601.

## Reconciliation

`reconcile` runs from the daily cron, `23 3 * * *` (resource plan
`crons[0]`). Like every cron run, it does nothing while the kill switch is
engaged. It first deletes expired nonce rows. Then:

| Case | Cause | Action |
|---|---|---|
| Validated batch row, no outbox message | Rows written by #599 before 0002 | Message added, identical to the one ingest writes. Every statement is idempotent; a second run adds nothing (tested). |
| Batch row with no lifecycle row | Same | Lifecycle row added. The migration also adds these for existing rows. |
| Quarantine object with no batch row, older than 15 minutes | The R2 put succeeded and the D1 transaction did not | Finding `object-without-batch`. The sender's retry of the same body writes the row, and the next run resolves the finding (tested). |
| Batch row whose quarantine object is missing | The object was deleted or lost outside this Worker | Finding `batch-without-object` |

**Limits of a run:**

- It deletes no object and no batch row.
- It never moves a batch along the state machine.
- It never fabricates a row from an object: the signature context (nonce,
  request) is not in the object, so only the signed retry can write the row.

The 15-minute grace period exists because an object younger than that may
belong to an ingest still writing its row.

## Failure handling

| Failure | Result |
|---|---|
| Any statement of the transaction fails (records, lifecycle, outbox, batch row) | Nothing of the batch is in D1; the answer is 503. Only the quarantine object remains. The sender retries with a new nonce and the same body. Tested for each statement and for the last record chunk. |
| Kill switch engaged between the switch read and the write | No batch row, so no records, lifecycle or outbox (tested). The answer is 503 `kill-switch-engaged`. |
| R2 list fails during reconciliation | The run throws, and the next day's run tries again. No partial findings are written for objects. |
| Listing larger than 200,000 objects | The object checks are skipped and the run logs `reconcile-incomplete`. The outbox and lifecycle repairs still ran. |

## Unknowns and limits

- **No live D1 run yet.** D1 semantics are emulated with node:sqlite: triggers,
  CHECK, `json_each`, `ON CONFLICT` and transactional `batch()`. D1 is SQLite
  and documents `batch()` as a transaction, but no live D1 run was made (no
  provisioning). Check this on the first owner-run deployment: write a batch
  with the outbox statement failing, then confirm no row exists.
- **Reconciliation cost grows with the store.** Each run lists the quarantine
  under `batches/` and reads every batch row. Its cost and memory grow with
  the store, until #602 retention bounds the quarantine. At the planned 50,000
  rows a day, 200,000 objects is about four days of quarantine.
- **No records for pre-0002 batches.** Batches recorded before 0002 get no
  `ingestion_records` rows: reconciliation does not re-read quarantine
  objects. Nothing has been deployed, so no such batch exists.
- **Daily DLQ check while the kill switch is engaged.** Whether it should run
  is an open owner question for #601. Reconciliation follows the plan and
  stops.

## Rollback

1. Roll the Worker back to the #599 version. Otherwise every ingest fails on
   the missing tables and answers 503.
2. Export the 0002 tables if their rows are needed.
3. Run `intelligence-worker/rollback/0002_metadata_outbox.down.sql`. It drops
   the six 0002 tables, with their indexes and triggers, and leaves every 0001
   table and row as it was.
4. Remove the migration's entry:
   `DELETE FROM d1_migrations WHERE name = '0002_metadata_outbox.sql';`

The test applies 0001 and 0002, runs the down script, and compares the whole
`sqlite_master` to 0001 alone. It then applies 0002 again. Re-applying 0002
starts the lifecycle of the kept batch rows, and reconciliation adds their
outbox messages.

## Tests

```bash
npm run test:intelligence-worker
```

```bash
npx tsc -p tsconfig.intelligence-worker.json
```

Mutation checks removed each of these guards in turn, and at least one test
failed each time:

- the seq step;
- the training CHECK;
- `dispatched_at` set once;
- the lifecycle backfill;
- the stored-state filter on records;
- the single transaction;
- the `maxObjects` stop;
- the grace period;
- the rights screening;
- the rollback drop.
