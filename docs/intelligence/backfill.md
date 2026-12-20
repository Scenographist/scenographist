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
  Scenographist/scenographist --out <store> [--workflow ci.yml] [--pages 10]
```

It prints one JSON summary line:

```json
{ "collected": 0, "recovered": 0, "skipped": 0, "failed": [], "gaveUp": 0, "tooManyAttempts": [], "complete": true, "stopped": null }
```

The fields:
- `collected`: attempts newly collected and written.
- `recovered`: attempts found already on disk with no checkpoint entry (after a crash), checked and then marked done. Nothing is downloaded for them.
- `skipped`: attempts the checkpoint already had as done.
- `failed`: each attempt that failed this time, with its code. It is tried again by the next invocation, whether or not its run is still in the pages read.
- `gaveUp`: failed attempts left alone because they have failed 5 times. They stay in the checkpoint with their last code for the owner to look at.
- `tooManyAttempts`: runs with more than 20 attempts. Only the first 20 are collected.
- `complete`: `true` once the walk has reached the oldest run. Until then, each invocation reads up to `--pages` more pages of history from where the last one stopped.
- `stopped`: `null`, or why the invocation stopped early: `rate-limited` (GitHub asked for a wait over a minute, or kept refusing) or `checkpoint-full`. Run again later; everything done so far is kept.

| Exit | Meaning |
|---|---|
| 0 | nothing failed and nothing stopped the run |
| 1 | at least one attempt failed, or the invocation stopped early |
| 2 | bad arguments, an unreadable run list, or a damaged checkpoint, or one walked with another `--workflow` |

## How one invocation works

1. **Read the checkpoint.** Missing means empty. It is parsed by the strict #587 parser and checked against a closed shape. A damaged or foreign checkpoint is refused (`checkpoint-invalid`). It is never reset, because a reset would make the backfill fetch everything again. A checkpoint walked with another `--workflow` filter is refused (`checkpoint-scope`), because its cursor counts pages of another listing.
2. **List runs.** `GET /actions/runs` (or `/actions/workflows/<file>/runs`), 100 a page, newest first, with no other filter: GitHub returns at most 1,000 results for a filtered query (`status`, `branch`, `created` …), which would hide everything older. Two reads:
   - the newest page, every time, for new runs and new attempts of recent runs;
   - while the walk is not complete, up to `--pages` pages of history from the checkpoint's cursor.

   A run that appears twice, because new runs shift the list while it is read, is kept once with its highest attempt. Runs not yet completed are skipped, and they hold the cursor at their page.
3. **Collect attempts.** The listed attempts, plus every `failed` attempt in the checkpoint that has failed fewer than 5 times, are taken oldest first. Attempts run from 1 to `run_attempt`. For each attempt the checkpoint does not have as `collected`:
   - `collectRun` (#595) fetches and checks the attempt.
   - `writeCollection` writes the whole attempt or nothing.
   - Only then is the checkpoint updated and written atomically: temporary file, fsync, rename, directory fsync.
4. **Move the cursor.** After a pass with no early stop, the cursor moves to the first history page that still holds an unfinished run, or else past the last page read. When that is past the end of the listing, the walk is `complete`, and later invocations read only the newest page.

### Crash safety

The attempt directory is written before the checkpoint entry. A crash between
the two leaves a complete attempt on disk with no entry. The next invocation
sees the directory before fetching anything and reads that attempt's
`_run.json`. If its schema, repository, run and attempt match and it lists its
artifacts, the attempt is marked `collected`, with the artifact count from that
record, and reported as `recovered`. If not, it is `store-mismatch`. That
includes an empty claim directory left by a crash inside `writeCollection`. A
mismatch is never overwritten, and the owner decides what to do with it. If
another process writes the attempt while this one downloads it,
`writeCollection` refuses (`already-collected`) and the same check applies.

### Retries and rate limits

- **Transient failures are retried:** the request failed outright, `429`,
  `5xx`, or a `403` that is a rate limit (`x-ratelimit-remaining: 0` or a
  `retry-after` header). That applies to the run list, the run metadata and a
  storage download. There are up to 3 extra tries.
- **The wait** is what the server asked for: `retry-after` seconds, or until
  `x-ratelimit-reset`. Without either it is a backoff of 1, 2 and 4 s (capped
  at 30 s, no jitter). A wait over a minute is not slept: the invocation stops
  with `stopped: "rate-limited"`, and so does a rate limit that outlasts its
  tries. The attempt in hand is not marked failed, because nothing was wrong
  with it, and the cursor does not move.
- **Everything else is not retried:** `401`, a plain `403`, `404`, `410`, a
  metadata mismatch, a store error. The attempt is recorded as `failed`, with
  its code and a running count of `tries`.
- **A download that keeps failing transiently** leaves the attempt `failed`
  with `download-transient`, and nothing is stored, so the next invocation
  downloads it again. A permanent download failure (`404`, `410`, a refused
  redirect) is stored at once as a `missing` receipt (`download-failed`). It is
  a receipt that the artifact could not be fetched, never a pass.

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
{"schema":"sceno.intelligence.backfill-checkpoint/v1","repository":"owner/name","workflow":null,"cursor":{"next":4,"done":false},
  "attempts": [
    {"key":"<run>/<attempt>","state":"failed","tries":2,"code":"metadata-unreadable"},
    {"key":"<run>/<attempt>","state":"collected","tries":1,"artifacts":3}
  ]
}
```

- The shape is closed: no other fields.
- `workflow` is the `--workflow` file the store was walked with, or `null`.
- `cursor.next` is the next history page to read; `cursor.done` is `complete`.
- `attempts` is a list rather than an object because the shared #587 parser
  allows at most 1,000 keys in an object. A repeated or malformed key is
  refused. Entries are written in numeric key order, one a line, so the same
  state is always the same bytes.
- At most 100,000 entries. A write that would pass that is refused before
  anything is written, and the invocation stops with `checkpoint-full`. The
  file is `0600`.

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
| Crash between write and checkpoint recovered with no download, count from `_run.json`; a concurrent writer recovered | recovery and race tests |
| Foreign store, wrong run or attempt, no artifact list, or empty claim is `store-mismatch` | mismatch test |
| `503`/`429`/`502` retried with backoff; `404` and malformed lists not retried | retry tests |
| Retries exhausted are recorded, retried by key on later invocations, and given up after 5 | retry tests |
| `403` rate limits, `retry-after` and `x-ratelimit-reset` honoured; long waits stop the invocation with the cursor unmoved | rate-limit tests |
| Transient download not stored until it succeeds; permanent one stored as `missing` at once | download tests |
| No filter sent; paging bounds; a cursor that walks 250 runs over three invocations and then reads only the newest page; an in-progress run holds it | run-list and cursor tests |
| Highest attempt kept across pages and across the newest page and history | deduplication tests |
| Two artifacts with one name refused; artifacts kept from attempt 1 by "re-run failed jobs" not claimed by attempt 2 | attribution tests |
| More than 20 attempts are capped and reported | attempts test |
| Strict, closed, deterministic checkpoint; duplicate keys, null entries, damage, a foreign repository and another workflow refused and left untouched; 100,000 entries read back and the 100,001st refused; no temporary file after a failed rename | checkpoint tests |
| Options and CLI checked before any call | option tests |

The collector tests gained cases for the changes it needed:
- attempt windows;
- event IDs;
- HTTP status and rate limits on errors, where only network, `429`, `5xx`
  and rate-limit `403`s are transient, and `downloadTransient` on a download
  that may still succeed.

**Mutation check, run locally on 20 December 2026.** 66 guards in
`backfill.mjs` were removed or weakened in turn, and each change turned at
least one test red. They include:
- skip-collected, tries counting, the give-up cap and retry by key;
- recovery before download, its artifact count and every field it matches;
- transient-only and bounded retries, the server's wait, the one-minute stop,
  backoff and its cap;
- in-progress holding, deduplication on both reads, the page bound and end
  detection, the cursor and its `done` rule;
- every checkpoint field check, the list form, strict parsing, key order, the
  entry limit and temporary-file cleanup;
- oldest-first order and every option check.

The collector's 60 mutations, run against both test files, include the new
rate-limit and transient rules. Each turned a test red except the empty-claim
cleanup already noted in `collector.md`.

A checkpoint over 1,000 entries could not be read back with the earlier
object form, because of the parser's key limit. The 100,000-entry test found
this, and the list form fixes it.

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
- **Re-runs of old runs.** GitHub lists runs by when they were created. A run
  re-run after the cursor has passed its page is not on the newest page, so
  its new attempt is not seen. Its earlier attempts are kept. A later option
  to re-read history, or a per-run lookup driven by the event that started
  the re-run, would close this; neither is built.
- **Artifact names are unique per attempt.** If two artifacts with one name
  fall in one attempt's window, both are refused (`duplicate-artifact`) and
  neither is downloaded: the collector cannot tell which one the manifest
  describes. "Re-run failed jobs" keeps attempt 1's artifacts in the run's
  listing; they were created inside attempt 1's window, so attempt 2 does not
  claim them, and an attempt-2 artifact that was expected but not re-uploaded
  is `missing` (`not-listed`).
- **One process per store.** Two backfills on one store will not corrupt it:
  `writeCollection` claims each attempt exclusively, and the checkpoint is
  replaced atomically. But the last writer's checkpoint wins, and the other
  process's progress is found again as `recovered`.
- **Hosting:** where it runs, and how often, belongs to the intelligence stack
  (#598–#602), which is not approved yet.

## Rollback

Revert the commits. They remove:
- the module, its tests and this page;
- the collector changes: attempt windows, `id` and `otherAttempts` in
  records, `status` and rate-limit details on errors, and
  `downloadTransient` on download failures.

A store written by the backfill stays readable without it: each attempt is a
normal #595 collection. The checkpoint is only read by this module.

No workflow changed.
