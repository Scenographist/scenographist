# Failure fingerprints and verified repairs (SCENO-INT-25, #605)

`scripts/intelligence/repair.mjs` links a failing test to the change that
repaired it, and keeps attempts that did not work. It reads `test-events/v1`
documents (SCENO-INT-04, #641) and Git objects. It has no npm dependencies and
does not run tests, change a job or read a token.

There are two record types. `repair.mjs` writes an advisory
`repair-assessment/v1` from loose files. `repair-qualification.mjs` writes the
shared #583 `repair/v1` from trusted CI artifacts, with full test-event
validation. Only the second can be admitted.

Assessments were first named `repair/v1` too, which #583 then defined with
different fields. A file written under the old name is now refused by both
validators; run `repair.mjs verify` again to get a new one.
Historical artifact collection remains part of #596.

## Trusted qualification

`repair-qualification.mjs` is the entry point for admission-ready records. Call
`qualifyRepair({ root, fingerprint, reproduction, regression, trusted, recordedAt, history })`
with two artifact members as `{ manifest, bytes }`. Provide `trusted.reproduction`
and `trusted.regression` separately from the artifacts. The verifier checks the
manifest digest, repository, exact revision, workflow, run, attempt, job and
artifact name, then hashes and parses the selected member. The selected path
comes from trusted metadata. The qualified result cites both manifest and member
digests. Collectors can replay verification by supplying the same evidence and
trusted metadata.

Qualification checks the full test-event documents against #583 and the runner
totals. The Git repair must be an ordered first-parent descendant (up to 64
fix commits). An independent regression comes from a different trusted CI run
on the same workflow and job. A verified result requires the original test
source at both commits, preservation of the earlier suite scope, and a passing
regression suite. The result holds a closed #583 `repair/v1` record for a
verified repair or a reproduced unsuccessful repair with failing assertions.
It keeps an explicit unverified qualification for missing, skipped, setup-only
or same-run evidence. Previously rejected patches in the trusted history stay
unverified on later passes.

The assessment record below is advisory: its CLI reads loose files, and
self-reported run IDs do not establish independent evidence. Keep assessments
separate from the trusted qualification ledger.

## Fingerprint

`f_` followed by 32 hex characters of SHA-256 over the repository, suite,
failure class, test file and assertion ID, joined by NUL.

| Class | Source | Assertion ID |
|---|---|---|
| `assertion-failure` | an event with outcome `assertion-failure` | the event's ID (`a_…`) |
| `setup-failure` | a file with outcome `setup-failure` | none: its tests are `setup-blocked`, not failed |

The fingerprint contains no message, stack, duration, commit or run, so a
failing test has the same fingerprint at every commit and on every machine.
Renaming the test, its `describe` block or its file gives it a new assertion ID
and so a new fingerprint (see #641).

## Assessment record

| Field | Content |
|---|---|
| `schema` | `sceno.intelligence.repair-assessment/v1` |
| `fingerprint` | `{id, failureClass, file, assertionId}`. The validator recomputes `id` from the other fields. |
| `repository`, `suite` | from the events. Before and after must match. |
| `beforeSha`, `afterSha` | the `testedSha` of each events document |
| `patchDigest` | SHA-256 of `git diff --binary --full-index --no-renames --no-color --no-ext-diff <before> <after>` |
| `status`, `reason` | see below |
| `reproduction` | `{eventsDigest, run}` for the before document: SHA-256 of its canonical JSON, and its CI run or `null` |
| `regression` | `{eventsDigest, run}` for the after document |
| `introduced` | sorted fingerprints that fail after and did not fail before |
| `digest` | SHA-256 of the canonical record without `digest` |

Unknown fields are refused everywhere. Free text is never stored.

### Status

| Status | Reason | When |
|---|---|---|
| `verified` | `null` | All of: the failure is in the before events; the same assertion is present and `passed` after; nothing new fails; the patch is not empty; and the two documents come from **two different CI runs** |
| `rejected` | `still-failing` | the fingerprint still fails after |
| | `introduced-failures` | other tests fail after that did not fail before |
| | `empty-patch` | the commits are equal or their diff is empty |
| | `reviewer-rejected` | `rejectAttempt()`: a person rejected an approach that passed its tests |
| `unverified` | `not-reproduced` | the before events do not show the failure |
| | `assertion-missing` | the test or file is gone after. Deleting or renaming a failing test is never a repair. |
| | `skipped-after` | the test is skipped or `todo` after |
| | `regression-not-independent` | either run is local (`null`), or both are the same CI run |

A `rejected` reason outranks an `unverified` one. A record cannot claim
`verified` without two different CI runs, two commits and nothing introduced.
The validator checks that.

### Negative knowledge

`checkLedger(records)` reads an ordered list. Once `(fingerprint, patchDigest)`
is rejected, a later `verified` record for the same pair is refused
(`verified-after-rejection`), so re-running a failed approach until it passes
cannot bless it. `rejectedApproaches(records, fingerprint)` lists the patch
digests not to try again. A different patch for the same failure is a different
approach.

## Use

```bash
node scripts/intelligence/repair.mjs fingerprints before.events.json
node scripts/intelligence/repair.mjs verify before.events.json after.events.json f_… repair.json
```

`--root <repo>` reads Git objects from another checkout.

| Exit | Meaning |
|---|---|
| 0 | fingerprints written |
| 1 | advisory attempt written |
| 2 | nothing written: unreadable or incomplete events, a bad fingerprint, or a commit this repository does not have |

## Evidence (actual runs, 19 December 2026)

Base `9f0cde63ad632c58d2c03a0cfa8896b4de8438ce`, Node v22.23.5:

- `node --test scripts/intelligence/*.test.mjs`: 8 of 8 passed. The file includes a golden record, `fixtures/repair/verified.repair.json`.
- `node --test scripts/ci/*.test.mjs`: 123 of 123 passed, including workflow and test-discovery checks.
- An end-to-end run on real code, in a throwaway local worktree. Nothing was pushed.
  1. A local commit, `0ebd0e2`, broke the head check in `shared/lens/arch/openings.ts`. Its revert is `c6beebe`.
  2. `npx vitest run worker/test/arch-opening-fit.test.ts --reporter=json` ran at each commit, with 5 of 6 and then 6 of 6 assertions passing.
  3. #641's `test-events.mjs` at `2fdfd9a` converted each report.
  4. `repair.mjs fingerprints` found one fingerprint, `f_025cd384…`.
  5. `repair.mjs verify` wrote `status: unverified`, `reason: regression-not-independent`, and exited 1. Both runs were local, so this is the correct result. The patch digest, `493744de…`, equals `git diff --binary --full-index 0ebd0e2 c6beebe | sha256sum`.

## Evidence (real CI, 23 December 2026)

Seven `intelligence-tests` artifacts of `main` runs went through
`qualifyRepair()`. Each zip matched the digest that GitHub's API reports. The
run, commit, workflow, job and attempt came from the same API, not from the
artifact.

| Failing run | Later run | Failures | Result |
|---|---|---|---|
| `1653962a` (51029118712) | `406cebae` (51296712091) | 5 | `rejected`, `still-failing`: the CAD tests failed again |
| `1653962a` | `b948c28b` and `2a4ce18c`, both passed | 5 | `unverified`, `test-source-changed`: the fix (#766) also added a case to the failing test file |
| `406cebae`, `f07f69b2` (51302122208) | `d97a8d5b` (51333310432) and `6a23bf2d`, both passed | 6 and 7 | refused: the reader could not read the reports |

The first `rejected` record is stored in
`fixtures/repair/ci-still-failing.qualification.json`. The artifacts expire
after 7 days, so later the digests can be compared but not replayed.

**Fault found.** The refused reports held a test title with U+200F, a
right-to-left mark. `test-events.mjs` accepted it, and the bounded reader
refuses such characters on purpose. All three Worker reports checked from
`f07f69b2` on were therefore written, uploaded and unreadable. The writer now
writes such characters as visible text (`\u200f`) and reads its own output back
before saving. The reader is unchanged. Reports that are already stored stay
unreadable.

Read without the trusted path, `d97a8d5b` repairs all 6 and 7 failures with the
same tests. That is an assessment, not a record: **no `verified` record from
real CI exists yet.** It needs a failure and its repair on `main` that are both
reported after this change.

## Limitations

- Fingerprints are as stable as #641's assertion IDs. A renamed test is a new failure.
- A setup failure is fingerprinted per file. Two different import errors in one file have the same fingerprint.
- `introduced` compares only the two documents given. If the after run covered fewer files than the before run, a failure in the missing files is not seen.
- Independence means "a different CI run". It does not mean a different workflow, runner or reviewer. A reviewer's independent check is recorded separately with `rejectAttempt()` or in review.
- A flaky test can pass once by chance. One independent pass is the bar here; more is for SCENO-INT-32 (#612).

## Failure handling and rollback

Invalid input exits 2 with a fixed message and writes nothing. To roll back,
revert the commit that adds `repair.mjs`, its test, its fixture and this page.
The CI step `node --test scripts/intelligence/*.test.mjs` is the same line that
#641 and #642 add, and runs only offline fixtures. Removing it leaves every
other job unchanged.
