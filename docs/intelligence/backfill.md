# Durable backfill and checkpoint (SCENO-INT-16, #596)

`scripts/intelligence/backfill.mjs` walks a repository's completed Actions
runs and collects every attempt of every run with the trusted collector
(`collector.mjs`, #595). It can be stopped and run again at any time: progress
lives in a checkpoint next to the store, and nothing already collected is
fetched or written twice. Checkpoint contract:
`sceno.intelligence.backfill-checkpoint/v1`.

## Use

```bash
GITHUB_TOKEN=<actions:read token> node scripts/intelligence/backfill.mjs \
  Scenographist/scenographist --out <store> [--workflow ci.yml] [--branch main] [--pages 10]
```

It prints one JSON summary line:

```json
{ "collected": 0, "recovered": 0, "skipped": 0, "failed": [], "tooManyAttempts": [], "complete": true }
```

The fields:
- `collected`: attempts newly collected and written.
- `recovered`: attempts found already on disk with no checkpoint entry (after a crash), checked and then marked done.
- `skipped`: attempts the checkpoint already had as done.
- `failed`: each attempt that failed, with its code. These are tried again on the next run.
- `tooManyAttempts`: runs with more than 20 attempts. Only the first 20 are collected.
- `complete`: `false` when the run list had more pages than `--pages` allowed. Run again, or raise `--pages`, to reach older runs.

| Exit | Meaning |
|---|---|
| 0 | nothing failed |
| 1 | at least one attempt failed |
| 2 | bad arguments, an unreadable run list after retries, or a damaged checkpoint |

## How one invocation works

1. **Read the checkpoint.** Missing means empty. It is parsed by the strict #587 parser and checked against a closed shape. A damaged or foreign checkpoint is refused (`checkpoint-invalid`). It is never reset, because a reset would make the backfill fetch everything again.
2. **List runs.** `GET /actions/runs` (or `/actions/workflows/<file>/runs`) with `status=completed`, 100 a page, newest first, at most `--pages` pages. A run that appears on two pages, because new runs shift the list, is kept once with its highest attempt. Runs not yet completed are left for a later run.
3. **Collect attempts.** Runs are taken oldest first, and attempts from 1 to `run_attempt`. For each attempt the checkpoint does not have as `collected`:
   - `collectRun` (#595) fetches and checks the attempt.
   - `writeCollection` writes the whole attempt or nothing.
   - Only then is the checkpoint updated and written atomically: temporary file, fsync, rename, directory fsync.

### Crash safety

The attempt directory is written before the checkpoint entry. A crash between
the two leaves a complete attempt on disk with no entry. The next run gets
`already-collected` from `writeCollection`, then reads that attempt's
`_run.json`. If its schema, repository, run and attempt match, the attempt is
marked `collected` and reported as `recovered`. If not, it is `store-mismatch`.
That includes an empty claim directory left by a crash inside
`writeCollection`. A mismatch is never overwritten, and the owner decides what
to do with it.

### Retries

- **Transient failures are retried:** the request failed outright, `429`, or
  `5xx`. That applies to the run list, the run metadata and a storage download.
  There are up to 3 extra tries, with backoff of 1, 2 and 4 s (capped at 30 s,
  no jitter).
- **Everything else is not retried:** `401`, `403`, `404`, `410`, a metadata
  mismatch, a store error. The attempt is recorded as `failed`, with its code
  and a running count of `tries`. The next invocation tries it again.
- **A download that keeps failing** is written as a `missing` receipt
  (`download-failed`), and the attempt counts as collected. It is a receipt
  that the artifact could not be fetched, never a pass.

## Idempotent identity

Every collected artifact has an ID, `col_` followed by 40 hex characters
(`eventId` in `collector.mjs`). It is derived from the repository, run ID,
attempt and artifact name, and from nothing else. Collecting the same attempt
again gives the same IDs and writes nothing (CI24-9). The ID appears in each
`record.json` and in the `_run.json` artifact list. Downstream ingestion (#599)
can deduplicate on it.

## Re-run attempts

Each attempt is its own directory, `<store>/<run>/<attempt>/`, so a re-run
never touches earlier attempts (CI24-10). GitHub lists artifacts per run, not
per attempt, so the collector now leaves out any artifact created outside the
attempt's `[run_started_at, updated_at]` window. Those are counted as
`otherAttempts` in `_run.json` and are never downloaded for this attempt.

An expected artifact that only another attempt uploaded is `missing`
(`not-listed`), never borrowed from that attempt. If the times are missing or
unparseable, nothing is left out, and the manifest's `runAttempt` (#586) is
what binds an artifact to its attempt.

## Checkpoint

```json
{
  "schema": "sceno.intelligence.backfill-checkpoint/v1",
  "repository": "owner/name",
  "attempts": {
    "<run>/<attempt>": { "state": "collected", "tries": 1, "artifacts": 3 },
    "<run>/<attempt>": { "state": "failed", "tries": 2, "code": "metadata-unreadable" }
  }
}
```

- The shape is closed: no other fields.
- Keys are written in numeric order, so the same state is always the same
  bytes.
- At most 100 000 entries. The file is `0600`.

## Tests

`node --test scripts/intelligence/backfill.test.mjs` runs in `workflow-lint`
through the existing `scripts/intelligence/*.test.mjs` step. It is offline: a
fake `fetch` serves runs, attempts, artifacts and storage, with injectable
failures. There is no token and no network.

| Case | Test |
|---|---|
| Every attempt of every completed run; in-progress runs left | first test |
| CI24-9: idempotent re-collection, byte-identical store, only the run list read | `CI24-9` |
| CI24-10: re-run beside the first, attempt 1 untouched, the other attempt's artifact not borrowed | `CI24-10` |
| CI24-11: expired artifact gets a missing receipt | `CI24-11` |
| Crash between write and checkpoint is recovered | recovery test |
| Foreign store, wrong attempt or empty claim is `store-mismatch` | mismatch test |
| `503`/`429`/`502` retried with 1 s, 1 s, 2 s; `404` not retried | retry tests |
| Retries exhausted are recorded, and succeed on the next run with `tries: 2` | retry test |
| Transient storage failure retried; persistent failure gives a `missing` receipt | download test |
| Paging bounds, `complete: false`, deduplication with the highest attempt, malformed lists | run-list tests |
| More than 20 attempts are capped and reported | attempts test |
| Strict, closed, deterministic checkpoint; duplicate keys, damage and a foreign repository refused and left untouched; no temporary file after a failed rename | checkpoint tests |
| Options and CLI checked before any call | option tests |

The collector tests gained three cases for the changes it needed:
- attempt windows;
- event IDs;
- HTTP status on errors, where only network, `429` and `5xx` are transient.

**Mutation check, run locally on 20 December 2026.** 37 guards in
`backfill.mjs` were removed in turn, and each removal turned at least one test
red. The guards include skip-collected, tries counting, checkpoint writes,
recovery matching, the transient-only and bounded retries, backoff and its cap,
in-progress skipping, deduplication, the page and attempt bounds, every
checkpoint field check, strict parsing, key order, temporary-file cleanup and
oldest-first order.

## Limitations

- **Not run against the live API.** As with #595, the shapes of
  `/actions/runs`, `/attempts/<n>` (`run_started_at`, `updated_at`) and
  artifact `created_at` follow the REST documentation and are not checked
  against a real repository.
- **Attempt windows rest on `updated_at` for the attempt.** If GitHub returns
  the run's latest `updated_at` for an older attempt, a later attempt's
  artifacts fall inside the earlier attempt's window. A bound artifact is then
  refused by its manifest's `runAttempt`; an unbound one is stored as unbound
  under the earlier attempt. This is unverified.
- **Order:** the run list is read newest first, and new runs can push old ones
  past the page limit while it is read. Each invocation is bounded and
  `complete` says when the walk stopped short, but there is no high-water mark,
  so a very long history needs several runs.
- **One process per store.** Two backfills on one store will not corrupt it:
  `writeCollection` claims each attempt exclusively, and the checkpoint is
  replaced atomically. But the last writer's checkpoint wins, and the other
  process's progress is found again as `recovered`.
- **Hosting:** where it runs, and how often, belongs to the intelligence stack
  (#598–#602), which is not approved yet.

## Rollback

Revert the commit. It removes:
- the module, its tests and this page;
- the three collector changes: attempt windows, `id` and `otherAttempts` in
  records, and `status` on errors.

No workflow changed.
