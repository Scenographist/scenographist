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
- Daily run: `src/index.ts`, `runDaily`
- Tests: `intelligence-worker/test/metadata.test.ts`
- Rollback: `intelligence-worker/rollback/0002_metadata_outbox.down.sql`

**Related issues.** The ingestion API is #599
([ingestion.md](ingestion.md)). The queue and the dead-letter queue are #601
([queue-dlq.md](queue-dlq.md)).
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

**Rights** apply to admissions and generations only. They are stored as the
*effective* rights, in four columns:

- `rights_retrieval`
- `rights_evaluation`
- `rights_repair`
- `rights_training`

All four are set, or none is, and `rights_training` can only be `denied`.

- **Generation:** its `rights` block as it is.
- **Admission:** its `rights` block only while its `state` is `approved`. In
  any other state (pending-review, rejected, revoked) every right is stored as
  `denied`, whatever the block says. This follows [schemas.md](schemas.md): a
  revoked admission grants nothing.

An admission row also carries `record_state` and `record_version` (its history
length: 1 pending, 2 decided, 3 revoked). CHECK constraints enforce all of
this:

- state and version go together (pending-review v1, approved or rejected v2,
  revoked v3);
- an admission row always has its four rights;
- a granted right on an admission row that is not `approved` is refused.
A malformed block grants nothing, though the #583 schema refuses one before
this point. Evidence kinds carry no rights: an admission grants them (#615).

Rows are per record, so an id approved and later revoked has two rows. Read
an admission's rights from the view **`admission_rights_current`**, never
from the rows directly: the view takes each id's highest version, and grants
nothing when two different records share that version (conflicting signed
documents).

Fields read from a record that has already been validated are stored only
with their declared type. Any other value is stored as NULL, never as text.

## Append-only and closed tables

A table is only append-only if INSERT is guarded too: `INSERT OR REPLACE` and
`REPLACE` delete the old row without firing delete triggers. So every such
table has a BEFORE INSERT trigger that refuses a row whose key already exists.
It fires before conflict resolution, so every `INSERT` form is refused:
`OR REPLACE`, `REPLACE`, `OR IGNORE` and plain. The tests try each form on
every table and check that nothing changed.

| Table | Insert | Update | Delete |
|---|---|---|---|
| `ingestion_batches` (0001; guarded from 0002 on) | new key only | refused | refused |
| `ingestion_records` | new key, validated batch only | refused | refused |
| `batch_state_transitions` | refused (seeded) | refused | refused |
| `batch_lifecycle` | new key, seq 0, the batch row's state | one transition, seq + 1 | refused |
| `batch_events` | only the lifecycle's own event, see below | refused | refused |
| `outbox` | new message id, validated batch only | `dispatched_at` once, `attempts` up | refused |

The `ingestion_batches` row is the source of the lifecycle and the outbox, so
0002 makes it append-only too. The ingest write inserts it with
`WHERE NOT EXISTS`, so a repeated body changes nothing.

A `batch_events` row is accepted only when it matches the lifecycle row as it
now stands: same seq, state and time, the deterministic event id, and a
`from_state` exactly when seq > 0. Only the lifecycle triggers can write one,
and an event can neither be forged nor overwritten.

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
`validated`: it was acted on when it was posted and is never queued. The step
trigger refuses to move it.

**Rules the triggers enforce:**

- A row starts at `seq` 0, in the state of its `ingestion_batches` row.
- An update must follow one transition and add exactly 1 to `seq`.
  `transitionBatch` updates `WHERE state = from AND seq = n`. Of two writers
  that read the same state, only one moves the batch; the other gets `false`
  (tested).
- `transitionBatch` checks `(from, to)` against `TRANSITIONS` and refuses a
  kill-switch batch before writing, throwing `NotATransition`. A caller bug
  therefore fails loudly instead of looking like a lost race.
- `batch_id` and `kind` never change, and rows are never deleted.

Every row insert and every step writes a `batch_events` row by trigger. That
table is append-only.

## One transaction per batch

`recordBatch` writes all of the following in one D1 `batch()` call. D1 runs
it as one transaction, and the emulation runs it as BEGIN/COMMIT with ROLLBACK
on any error.

1. The `ingestion_batches` row (#599). It is written only when no row exists
   for `(batch_id, kind)` and, except for kind kill-switch, only when the kill
   switch is released at the write.
2. The records, for a validated batch only. They are written in chunks of at
   most 512 KiB of JSON each, read with `json_each`, so no bound value nears
   D1's 2 MB limit. A 1 MiB body splits into a few statements of the same
   transaction.
3. The lifecycle row. Its first event follows by trigger.
4. The outbox message, for a validated batch other than kill-switch.

Statements 2 to 4 select the stored row that this request wrote: same key id
and nonce, and nonces are claimed once per key. They take the state from that
row, not from the request, and skip any child row that already exists.

- **No row inserted.** If statement 1 inserted nothing (switch engaged, or a
  row already there), statements 2 to 4 write nothing, and the append-only
  triggers are never reached.
- **Mismatched input.** A validated input over a stored rejected row writes
  no record and no message (tested).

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
| Batch in lifecycle state `validated` with no outbox message | Rows written by #599 before 0002 (the migration starts their lifecycle) | Message added, identical to the one ingest writes. Idempotent: a second run adds nothing (tested). |
| Quarantine object with no batch row, older than the grace period | The R2 put succeeded and the D1 transaction did not | Finding `object-without-batch`. The sender's retry of the same body writes the row, and the next run resolves the finding (tested). |
| Unprocessed batch (`validated`, `queued` or `dead-lettered`) received before the grace period, whose quarantine object is missing | The object was deleted or lost before processing | Finding `batch-without-object`. It is resolved once the object is back or the batch is processed. |

**Bounded work.** These choices keep each run's cost from growing with every
batch ever ingested:

- **Unprocessed batches only.** Batch rows are read through `batch_lifecycle`
  by state, so a processed batch whose object #602 has retired costs nothing
  (tested with 120 retired batches over three runs: no finding written).
- **Row limit and cursor.** At most `RECONCILE_MAX_ROWS` (10,000) outbox
  repairs and batch rows per run.
  - The batch scan resumes after the cursor stored in `reconcile_state`
    (last received_at, batch_id, kind) and wraps to the start once it reaches
    the end. Every unprocessed batch is therefore checked within
    ceil(unprocessed / 10,000) runs, and newer batches are never starved
    behind the oldest ones (tested).
  - `complete` is true on the run that reaches the end of the scan.
  - An open `batch-without-object` finding outside the current page is
    re-checked directly: still unprocessed and still no object keeps it open;
    otherwise it is resolved (tested).
  - Outbox repairs cannot starve: a repaired batch leaves the set of batches
    missing a message.
- **Findings written only when new or reopened.** An open finding is not
  rewritten.
- **Grace period on both sides.** It is 15 minutes. An object that young may
  belong to an ingest still writing its row. A batch row received within the
  grace period is not checked either, so a batch written while the listing
  runs is not reported.

**Limits of a run:**

- It deletes no object and no batch row.
- It never moves a batch along the state machine.
- It never fabricates a row from an object: the signature context (nonce,
  request) is not in the object, so only the signed retry can write the row.
- A quarantine key that is not a batch key is reported as
  `object-without-batch`, never parsed into a lookup.

## Failure handling

| Failure | Result |
|---|---|
| Any statement of the transaction fails (records, lifecycle, outbox, batch row) | Nothing of the batch is in D1; the answer is 503. Only the quarantine object remains. The sender retries with a new nonce and the same body. Tested for each statement and for the last record chunk. |
| Kill switch engaged between the switch read and the write | No batch row, so no records, lifecycle or outbox (tested). The answer is 503 `kill-switch-engaged`. |
| R2 list fails during reconciliation | The run throws, and the next day's run tries again. No partial findings are written for objects. |
| Listing larger than 200,000 objects | The object checks are skipped and the run logs `reconcile-incomplete`. The outbox repairs still ran. |

## Unknowns and limits

- **No live D1 run yet.** D1 semantics are emulated with node:sqlite: triggers,
  CHECK, `json_each`, `ON CONFLICT` and transactional `batch()`. D1 is SQLite
  and documents `batch()` as a transaction, but no live D1 run was made (no
  provisioning). Check this on the first owner-run deployment: write a batch
  with the outbox statement failing, then confirm no row exists.
- **D1 query count.** A run makes about RECONCILE_MAX_OBJECTS / 500 lookups
  for listed objects, plus open-findings / 500, plus about 6 other statements.
  That is about 400 at the current limits, under the 1,000 queries per
  invocation of Workers Paid, which the plan requires. Raising
  RECONCILE_MAX_OBJECTS must keep it under that limit.
- **R2 listing cost grows with the quarantine.** Each run lists the
  quarantine under `batches/`, so its cost and memory grow with the
  quarantine's size until #602 retention bounds it. At the planned 50,000
  rows a day, 200,000 objects is about four days of quarantine. The D1 side
  is bounded (see Reconciliation).
- **No records for pre-0002 batches.** Batches recorded before 0002 get no
  `ingestion_records` rows: reconciliation does not re-read quarantine
  objects. Nothing has been deployed, so no such batch exists.
- **The kill switch and the daily crons.** The daily run (`23 3 * * *`:
  reconcile, the stuck sweep, dispatch) stops while the switch is engaged.
  The dead-letter check runs on its own cron, `17 3 * * *` (`runDlqMonitor`),
  which the owner exempted, so it keeps running (see
  [queue-dlq.md](queue-dlq.md), "Dead-letter check").

## Rollback

1. Roll the Worker back to the #599 version. Otherwise every ingest fails on
   the missing tables and answers 503.
2. Export the 0002 tables if their rows are needed.
   Roll back 0004 first ([evidence-storage.md](evidence-storage.md)). Its view
   honours recorded revocations, and re-applying 0002 would replace it with
   the older one. While 0004 is applied, the 0002 script fails at its first
   statement (`evidence_revocations already exists`) and changes nothing. If 0004 cannot be rolled back
   because revocations are recorded, 0002 stays too.
   Then roll back 0003 ([queue-dlq.md](queue-dlq.md)). Its trigger on
   `batch_lifecycle` lets a dead-lettered batch be queued again only with an
   owner approval. Dropping the table drops the trigger, and re-applying 0002
   does not restore it. While 0003 is applied, the 0002 script fails
   (`dlq_replays already exists`) and changes nothing.
3. Run `intelligence-worker/rollback/0002_metadata_outbox.down.sql`. It drops
   the seven 0002 tables with their indexes and triggers, the view, and the
   three triggers 0002 put on `ingestion_batches`. The 0001 tables and rows
   are kept, and `ingestion_batches` becomes mutable again, as before 0002.
4. Remove the migration's entry:
   `DELETE FROM d1_migrations WHERE name = '0002_metadata_outbox.sql';`

The down script deletes the processing history: every lifecycle row, every
event and every outbox message, dispatched or not. Re-applying 0002 restarts
every kept batch as `validated` or `rejected`, and reconciliation then queues
every validated one again, even one already processed or dead-lettered. On a
database that has processed batches, export the 0002 tables before step 3 and
restore them after a re-apply; do not rely on the re-apply alone.

The test applies 0001 and 0002, runs the down script, and compares the whole
`sqlite_master` to 0001 alone. It then applies 0002 again.

## Tests

```bash
npm run test:intelligence-worker
```

```bash
npx tsc -p tsconfig.intelligence-worker.json
```

Mutation checks removed each of these guards in turn, and at least one test
failed each time:

- each BEFORE INSERT guard (batches, records, lifecycle, outbox, events);
- the events' match to the lifecycle;
- the `ingestion_batches` update guard;
- the kill-switch step refusal and the JS transition check;
- the admission-rights CHECK and the code's effective rights;
- the view's conflict rule;
- the seq step;
- the training CHECK;
- `dispatched_at` set once;
- the lifecycle backfill;
- the state filter, the received-at cutoff, the scan cursor and the direct
  re-check of open findings in reconciliation;
- the NULL-safe `attempts` check;
- the admission state/version CHECK and the non-NULL rights CHECK;
- the open-finding skip;
- the single transaction;
- the `maxObjects` stop;
- the grace period;
- the rights screening;
- the rollback drops.
