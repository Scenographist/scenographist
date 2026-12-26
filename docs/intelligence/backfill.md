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
{ "collected": 0, "recovered": 0, "skipped": 0, "failed": [], "gaveUp": 0, "tooManyAttempts": [], "pending": 0, "complete": true, "stopped": null }
```

The fields:
- `collected`: attempts newly collected and written.
- `recovered`: attempts found already on disk with no checkpoint entry (after a crash), checked and then marked done. Nothing is downloaded for them.
- `skipped`: attempts the checkpoint already had as done.
- `failed`: each attempt that failed this time, with its code (`invalid-record`: what was collected breaks the record schema, so nothing was stored; `store-error`: it could not be written). It is tried again by the next invocation, whether or not its run is still in the pages read.
- `gaveUp`: failed attempts left alone because they have failed 5 times. They stay in the checkpoint with their last code for the owner to look at. The command exits 1 while there are any, as it does for `failed` and `stopped`.
- `tooManyAttempts`: runs with more than 20 attempts. Only the first 20 are collected, so the command exits 1 while it sees such a run.
- `pending`: runs seen but not yet completed (queued, waiting for an approval, in progress). They are checked again by ID on every invocation, and never hold the walk back.
- `complete`: `true` once the walk has reached the oldest run. Until then, each invocation takes up to `--pages` pages, newest runs first, then older history.
- `stopped`: `null`, or why the invocation stopped early: `rate-limited` (GitHub asked for a wait over a minute, or kept refusing), `checkpoint-full` or `pending-full` (500 runs pending). Run again later; everything done so far is kept.

| Exit | Meaning |
|---|---|
| 0 | nothing failed and nothing stopped the run |
| 1 | an attempt failed or was given up on, a run has more attempts than are collected, or the invocation stopped early |
| 2 | bad arguments, an unreadable run list, or a damaged checkpoint, or one walked with another `--workflow` |

## How one invocation works

1. **Read the checkpoint.** Missing means empty. It is parsed by the strict #587 parser and checked against a closed shape. A damaged or foreign checkpoint is refused (`checkpoint-invalid`). It is never reset, because a reset would make the backfill fetch everything again. A checkpoint walked with another `--workflow` filter is refused (`checkpoint-scope`), because its anchors belong to another listing.
2. **Failed attempts, by key.** Every `failed` attempt that has failed fewer than 5 times is tried again, wherever its run now is in the list.
3. **Pending runs, by ID.** Each pending run is read with `GET /actions/runs/<id>`. A completed one has its attempts collected and leaves the list. One still running stays. One that is gone (a permanent error) becomes a `failed` entry for its attempt 1, retried and given up like any other.
4. **Forward to the front of the list.** The run list is `GET /actions/runs` (or `/actions/workflows/<file>/runs`), 100 a page, newest first, with no other filter. GitHub returns at most 1,000 results for a filtered query (`status`, `branch`, `created` …), which would hide everything older. The walk keeps two anchors: the newest run it has reached and the oldest, each with its ID and its rank in the list (1 = oldest).
   - The rank only says which page to read. The ID decides what is taken.
     When the newest anchor is found somewhere other than where its rank
     put it (runs were deleted, or `total_count` changed), both ranks are
     corrected by that difference, so the history read lands on its page
     too.
   - From the page that holds the newest anchor now, the walk takes every run newer than it, page by page towards page 1.
   - However many runs arrived since the last invocation, none is skipped. If more arrive while it reads, pages only shift, and the anchor is found again by ID.
   - Going forward, a page with no run at or below the anchor follows on from the page below it only if a second read of that page shows the same first run at its top and the same run count. A count alone is not enough, because new runs and deletions of the oldest ones can cancel out. Otherwise runs have moved onto the page already read, and the walk carries on from the second read. This costs one more read for each forward page that doesn't overlap the one below it.
   - Going back, a page that starts below the anchor follows on from the page above only if the list held the same number of runs when each was read. Arrivals there create an overlap, so only deletions can open a gap, and deletions lower the count.
   - Page 1 is always taken whole, so a new attempt of a recent run (a re-run) is seen. Attempts already collected are skipped without a request.
5. **Back into older history**, while the walk is not complete: from the page that holds the oldest anchor, every run older than it, page by page. The walk is `complete` at the end of the list.
6. **Recheck older runs for new attempts**, once the walk was already complete when the invocation started. What is left of `--pages` re-reads the list from page 2 down and takes any attempt the checkpoint does not have. See [Re-runs of older runs](#re-runs-of-older-runs).
7. **Collect attempts.** A completed run's attempts 1 to `run_attempt` are collected, oldest first. A run not yet completed goes to the pending list. For each attempt the checkpoint does not have as `collected` (each tried at most once per invocation):
   - `collectRun` (#595) fetches and checks the attempt.
   - `writeCollection` writes the whole attempt or nothing.
   - Only then is the checkpoint updated and written atomically: temporary file, fsync, rename, directory fsync.

   An anchor moves only after every run it passes has been taken, so a stopped invocation never leaves a gap.

`--pages` (default and maximum 10) bounds the pages that take runs. At most 5
more may be read only to find where an anchor is now.

### Crash safety

The attempt directory is written before the checkpoint entry. A crash between
the two leaves a complete attempt on disk with no entry. The next invocation
sees the directory before fetching anything and reads that attempt's
`_run.json`. Recovery needs all of these:
- its schema, repository, run and attempt match, and it lists its artifacts,
  each with a known outcome;
- each artifact it lists, other than a refused one, has a `record.json` with
  the same schema, repository, run, attempt, ID, name and outcome. The ID must
  be the one `eventId` gives. A record from before #596 has no ID in either
  file, and is still accepted;
- every member path in that record passes `safePath` (#587), and every file it
  marks as stored is there with its `storedSha256`;
- nothing on the way is a symbolic link, from the run directory down to each
  file, and no file is over the #587 limits (64 MiB for a record, 256 MiB for a
  stored member). A larger file is not read.

Then the attempt is marked `collected`, with the artifact count from that
record, and reported as `recovered`. Otherwise, for example after an
incomplete restore, it is `store-mismatch`, and the files are left as they are. A
mismatch is never overwritten, and the owner decides what to do with it. An
*empty* directory is the claim `writeCollection` makes before renaming the
finished attempt over it; a crash between the two leaves it. It is removed
(`rmdir`, which refuses anything not empty) and the attempt is collected. If
another process writes the attempt while this one downloads it,
`writeCollection` refuses (`already-collected`) and the same check applies.

### A store from before today's rules

An older collector stored text files, kept the files of refused artifacts and
redacted less. An attempt counts as collected only if:

- today's rules would store exactly the same bytes for every file;
- its records fit today's schema, so no name in them holds a secret;
- nothing is there that the records do not list.

If not, it is `store-outdated` and its files are left as they are.

An attempt the checkpoint already calls collected is not read again by a normal
run, so check the whole store once after a rule changes:

```bash
node scripts/intelligence/backfill.mjs <owner/name> --check <dir>
```

It reads only, needs no token and prints run and attempt numbers with a code,
never contents. Exit 0: every attempt it finds passes. 1: something does not, or
there is nothing to check. It does not notice an attempt that was deleted.

**If any attempt is reported**, treat the whole store as holding secrets.
`store-mismatch` counts too, because an incomplete attempt can also be an old one:

1. Stop anything that reads the store. Do not open or print its files. If it may
   have held a real credential, the owner replaces that credential now: deleting a
   copy does not make it safe again.
2. The owner moves it to a private place outside the repository and any backup
   or sync, readable by them only (`chmod 700`).
3. Run backfill into a new, empty directory, and run `--check` on that. An
   artifact GitHub has already deleted comes back as a missing receipt, never as
   a pass.
4. The owner deletes the old store.

The check reads this store only. A copy made elsewhere, or a batch already sent
to the ingestion Worker, has to be looked for separately. That Worker deletes
nothing itself (ingestion.md).

### Retries and rate limits

- **Transient failures are retried:** the request failed outright, `429`,
  `5xx`, or a `403` that is a rate limit (`x-ratelimit-remaining: 0` or a
  `retry-after` header). That applies to the run list, the run metadata and a
  storage download. A download is also tried again after a `401`, `403` or
  `408`: a token or a signed URL ran out, which says nothing about the artifact.
  There are up to 3 extra tries.
- **The wait** is what the server asked for: `retry-after` seconds, or until
  `x-ratelimit-reset`. Without either it is a backoff of 1, 2 and 4 s (capped
  at 30 s, no jitter). A wait over a minute is not slept: the invocation stops
  with `stopped: "rate-limited"`, and so does a rate limit that outlasts its
  tries, whether the API or storage answered it. The attempt in hand is not marked failed, because nothing was wrong
  with it, and the anchors do not move past it.
- **Everything else is not retried in the same run:** for metadata, `401`, a plain `403`, `404`, `410`, a
  metadata mismatch, a store error. The attempt is recorded as `failed`, with
  its code and a running count of `tries`.
- **A download that keeps failing transiently**, other than a rate limit, leaves the attempt `failed`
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

### Re-runs of older runs

A run can be re-run after newer runs have pushed it off page 1. Its new
attempt changes nothing about its place in the list, so the walk alone would
never see it. The recheck finds it by reading the older pages again:

- It uses only the pages the walk left over from `--pages`. With `--pages 1`
  it runs only when page 1 had no new run.
- The place reached is kept in `recheck.json` in the store:
  `{"schema":"sceno.intelligence.backfill-recheck/v1","repository":"owner/name","workflow":null,"nextRank":1400}`.
  `nextRank` is the rank of the next run to read, or `null` for a new pass
  from page 2. An invocation makes at most one pass.
- The file marks nothing as collected. If it is missing, damaged or from
  another repository or workflow, the pass starts again. The checkpoint
  format is unchanged, and an older version of the script ignores this file.
- A re-run still in progress goes to the pending list, and is collected by ID
  once it completes.
- Attempts already collected cost no request, and are counted in `skipped`.

A new attempt is therefore found within one full pass: at the default of 10
pages, about one invocation per 1,000 runs of history. Artifacts expire, so
run the backfill often enough for a pass to finish within their retention.
Until then the attempt is not reported as missing; the summary does not say
how far a pass has got.

## Checkpoint

```json
{"schema":"sceno.intelligence.backfill-checkpoint/v1","repository":"owner/name","workflow":null,"walk":{"newest":{"id":"9001","rank":2500},"oldest":{"id":"4100","rank":1201},"done":false},"pending":["8990","8999"],
  "attempts": [
    {"key":"<run>/<attempt>","state":"failed","tries":2,"code":"metadata-unreadable"},
    {"key":"<run>/<attempt>","state":"collected","tries":1,"artifacts":3}
  ]
}
```

- The shape is closed: no other fields.
- `workflow` is the `--workflow` file the store was walked with, or `null`.
- `walk.newest` and `walk.oldest` are the anchors (both `null` before the
  first run is taken); `walk.done` is `complete`.
- `pending` holds run IDs in ascending order, at most 500.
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
| Foreign store, wrong schema, run or attempt, or no artifact list is `store-mismatch`; an empty claim is removed and collected, a non-empty directory kept | mismatch and claim tests |
| A partly restored attempt (a `record.json` or stored file missing or changed, a record for another outcome or attempt, an artifact name that is a path) is `store-mismatch` and left intact; repaired, it is recovered | partial-restore test |
| An attempt holding a text file, a multi-line string or a value today's redaction would change is `store-outdated`, recovered or checked, and left intact | outdated-store test |
| A symbolic link anywhere in the attempt, even to matching content, an unknown outcome, a wrong event ID, a member list that is not a list, an unsafe member path or an oversized file is `store-mismatch`; a record from before event IDs is recovered | recovery tests |
| `503`/`429`/`502` retried with backoff; `404` and malformed lists not retried | retry tests |
| Retries exhausted are recorded, retried by key on later invocations, and given up after 5 | retry tests |
| `403` rate limits, `retry-after` and `x-ratelimit-reset` honoured; long waits stop the invocation with the walk unmoved; storage still rate-limiting after the last retry stops too, without a failed entry | rate-limit tests |
| Transient download not stored until it succeeds; permanent one stored as `missing` at once | download tests |
| No filter sent; pages checked (fields, size, newest-first order) | run-list test |
| 250 runs walked over three invocations, then only the newest page read | walk test |
| 250 new runs between invocations and 30 more while reading: all taken, no gap | gap test |
| Runs deleted from the list, newer than or between the anchors: older runs are still found by ID, and an overshooting estimate steps back | deletion tests |
| Runs arriving between two forward page reads (also with the oldest deleted, so the count does not change), or deleted between two backward ones: none skipped; page 1 read again rather than reused once the list has changed | Session 04 repro tests |
| A run waiting forever is pending, the walk completes, and it is taken once it finishes; a vanished or misreported one becomes a failed entry; a transient error keeps it; a long rate limit stops; the list is bounded | pending tests |
| Ranks put each read on the anchor's page (history and forward); a one-page list takes one request | rank test |
| A re-run of a run behind page 1 is collected, across invocations with a small page budget; one in progress becomes pending; a damaged or foreign `recheck.json` starts the pass again; a rate limit keeps the place | recheck tests |
| A `total_count` 100 too high: every run still taken, the walk completes | count test |
| A listing that never reaches the anchor stops after 5 extra reads | bound test |
| Two artifacts with one name refused; artifacts kept from attempt 1 by "re-run failed jobs" not claimed by attempt 2 | attribution tests |
| More than 20 attempts are capped and reported | attempts test |
| Strict, closed, deterministic checkpoint; bad anchors (order, ranks, types), unsorted or repeated pending IDs, duplicate keys, null entries, damage, a foreign repository and another workflow refused and left untouched; 100,000 entries read back and the 100,001st refused; no temporary file after a failed rename | checkpoint tests |
| Options and CLI checked before any call | option tests |

The collector tests gained cases for the changes it needed:
- attempt windows;
- event IDs;
- HTTP status and rate limits on errors, where only network, `429`, `5xx`
  and rate-limit `403`s are transient, and `downloadTransient` on a download
  that may still succeed.

**Mutation check, run locally on 20 December 2026.** 102 changes to
`backfill.mjs`, each removing or weakening one guard, were made in turn, and
each turned at least one test red. They include:
- skip-collected, once per invocation, tries counting, the give-up cap and
  retry by key;
- recovery before download, its artifact count, every field it matches, and
  the empty-claim removal;
- transient-only and bounded retries, the server's wait, the one-minute stop,
  backoff and its cap;
- every run-list check;
- the anchors: what each direction takes, the joins between pages (the
  second read forward, the equal-count rule back), the rank
  estimates and their correction, end-of-list detection, and both read bounds;
- the pending list: adding, removing, its bound, and each kind of error when
  a pending run is read;
- every checkpoint field check, the list form, strict parsing, key order, the
  entry limit and temporary-file cleanup;
- oldest-first order and every option check.

After CODEX-02's review, 16 more changes were made in turn to the new
guards. They cover each check that makes recovery verify the stored records
and files, and the storage rate-limit stop. 14 turned a test red at once. Two
were then dealt with: the members-list check was redundant (a value that is
not a list throws, which also refuses recovery) and was removed, and a test
now covers a member that was not stored. In the collector, the 3 changes to
the refused-artifact write and the storage rate-limit flag were all caught.

Two guards were redundant, and were removed rather than tested: a directory
check before `rmdir`, which refuses anything not empty, and a second
end-of-list condition.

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
  refused by its manifest's `runAttempt`, an unbound one as
  `ambiguous-attempt`. On 23 December 2026, four re-run CI runs of this
  repository each gave two windows that did not overlap, with every artifact
  inside exactly one. Attempts stored before this check are not re-examined.
- **Run IDs follow creation order.** The list is ordered by creation, and
  the walk compares run IDs to decide what is newer. GitHub assigns run IDs
  in increasing order, but this is not a documented guarantee; the walk
  refuses a page whose IDs are not strictly decreasing (`runs-unreadable`).
- **Re-runs of old runs.** A re-run does not move a run in the list. A new
  attempt of a run on page 1 is seen, and so is one of a run still pending.
  One of an older, completed run is found by the recheck, within one full pass
  over the list (see [Re-runs of older runs](#re-runs-of-older-runs)).
- **Deleted runs** change ranks. The walk finds its anchors by ID, so it
  takes the right runs. It corrects the ranks once it has found the newest
  anchor, but may read up to 5 extra pages in an invocation; past that it
  stops and carries on next time.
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
