# Failure fingerprints and verified repairs (SCENO-INT-25, #605)

`scripts/intelligence/repair.mjs` links a failing test to the change that
repaired it, and keeps attempts that did not work. It reads `test-events/v1`
documents (SCENO-INT-04, #641) and Git objects. It has no npm dependencies and
does not run tests, change a job or read a token.

The schema is provisional. SCENO-INT-03 (#583, Session 01) owns the closed
schemas. Until it lands, `validateRepair()` is the closed check. The
test-events input is checked only for the fields read here; its full check is
`validateTestEvents()` in #641. Collecting events from past runs is
SCENO-INT-16 (#596), and this module does not do it.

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

## Repair record

| Field | Content |
|---|---|
| `schema` | `sceno.intelligence.repair/v1` |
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
| 0 | written; `verify`: `verified` |
| 1 | written; not verified |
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

No `verified` record from real CI exists yet. Producing one needs events
collected from two CI runs (SCENO-INT-08 #588 and SCENO-INT-16 #596).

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
