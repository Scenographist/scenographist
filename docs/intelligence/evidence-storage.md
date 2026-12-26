# Verified evidence storage and recovery rehearsal

The #602 queue consumer verifies the quarantined body's SHA-256 and promotes
the same bytes to the private evidence bucket at
`objects/sha256/<digest>.jsonl`. The quarantine and verified writes use an
R2 conditional create. If an evidence writer loses the race, it checks the
stored bytes before treating the operation as a success. The queue marks a
batch processed after a successful promotion. A write acknowledged by R2 but
lost to the consumer is safe to retry. A conflicting digest fails
verification and leaves the existing bytes available for investigation.

The storage capability has no delete operation. The Worker has no public
object or restore endpoint. Content addressing identifies the bytes and the
conditional write constrains this code path. An account operator with
independent bucket privileges can still change the storage. The application
integrity checks and private-bucket policy both matter.

The queue checks the kill switch again after reading quarantine and before
writing verified evidence. A storage request already issued can complete
after an engagement. The existing lifecycle, queue retries and replay
approval rules continue to apply.

## Revocation and retention

An accepted, reviewer-signed admission revocation records a terminal subject
tombstone in the same D1 transaction as the batch. The scope is repository,
subject kind and canonical record digest. Existing key revocation still uses
the separate, read-only key registry. The private record lookup is available
to a caller that already has reviewer read authorization. It verifies one
record against its batch, and checks revocation both before and after reading
the bytes. An older admission revocation without a subject projection blocks
lookups for that repository until it is reconciled from verified source data.

The planned weekly cron runs a bounded, read-only inventory across the two
private prefixes while the main kill switch is released. It reports counts,
the oldest observed age and whether both listings completed. Eight pages of
250 objects per bucket bound the scan. Live retention periods remain unset
pending the owner's decision. Tests can supply a versioned age policy and
inspect review counts. A review count has no authority to delete evidence.
The #601 DLQ monitoring exemption is independent of this weekly report.

## Local backup and restore

`intelligence-worker/local/recovery.ts` captures an isolated SQLite fixture
using SQLite's backup API and copies its referenced R2 fixture bytes.
Processed batches require verified objects and may retain quarantine copies.
Batches that have yet to complete processing require their quarantine bytes.
Unreferenced R2 objects stay outside the snapshot for separate reconciliation.
Missing required or corrupt objects make capture fail.

The private backup directory contains a versioned manifest, the SQLite file
and content-addressed payload files. The manifest binds the tested SHA,
snapshot time, paths, sizes and digests. The operator records its digest
independently of the directory. A fresh local restore checks that trusted
digest, the metadata and payload hashes, SQLite schema and integrity checks,
foreign keys, and that all required D1 references are present. It publishes
only a fresh local SQLite file and an in-memory recovered inventory.

The current trusted metadata ledger is a separate restore input. Recovery
merges its terminal revocations with the restored ledger, so a newer
revocation survives an older snapshot and denies the historical admission rights. The recovered kill switch starts
engaged. The independent key registry, queue deliveries, account settings and
secret values are outside the archive. The fixture source is quiesced for
the rehearsal. Cross-service live snapshot consistency requires a separate
owner procedure.

```bash
node scripts/intelligence/resource-plan.mjs
node --test scripts/intelligence/resource-plan.test.mjs
node --import tsx --test intelligence-worker/test/recovery.test.ts
```

## Rollback

Rollback the Worker code with the switch engaged and keep migration 0004 and
the terminal revocation ledger. Retain verified objects and recovery evidence
for an owner decision. [Owner commissioning checklist](owner-commissioning.md).

`intelligence-worker/rollback/0004_evidence_revocations.down.sql` removes
migration 0004 only while no revocation is recorded. Otherwise its first
statement fails (`evidence_revocations is append-only`) and nothing changes.
The 0002 rollback refuses to run while 0004 is applied. Without these checks, rolling back and
re-applying 0002 brought back a rights view that ignores the ledger, so an
approval restored from an export read as current after it had been revoked.
Run each script as one transaction, or stop at the first error.

**Revocations accepted while 0004 is rolled back.** Migration 0004 does not
copy existing records into the ledger, so these stay missing from it after a
re-apply. The live database still treats the admission as revoked and refuses
evidence reads for its whole repository. A restore takes newer revocations
only from the ledger, so `restoreLocalBackup` refuses to run
(`revocation ledger is incomplete`). It refuses for the same reason once 0002
has been rolled back and any admission had been recorded: that rollback
deletes the records, so nothing can show that none of them was a revocation.
There is no tool yet to add the missing rows.

The ledger given as current must also hold every batch of decisions that the
backup holds. An empty or older database is refused (`current revocation ledger
is older than the backup`), since it could hide a revocation. **A ledger exactly as old as the backup
passes, so always give the newest one.** After an older backup went live, a
newer backup is refused too: use the newest ledger that was kept from before.

```bash
node --import tsx --test intelligence-worker/test/rollback.test.ts
```
