# Browser receipts (SCENO-INT-05, #585)

`scripts/intelligence/browser-receipt.mjs` does two things:
- It writes one receipt per Playwright shard, bound to the repository, the
  tested commit and the run, attempt and job that produced it.
- It checks that a set of receipts is an exact partition of one shard plan.

It adds no verification logic of its own. The receipt wraps what the
`studio-e2e-shard` job already computes, and the set check is the aggregation
step's own `reconcile()`.

| Reused | From |
|---|---|
| Safe summary: outcome, counts, flaky | `publicDiagnostics()` in `scripts/e2e-diagnostics.mjs` |
| Per-shard check: empty, all-skipped, unapproved skip, duplicate ID, planned vs executed, shard mismatch | `checkReport()` in `scripts/e2e-diagnostics.mjs` |
| Approved skips | `scripts/e2e-approved-skips.json` via `loadApprovedSkips()` |
| Plan and digest | `scripts/e2e-shards.mjs --plan`, `assignmentDigest()` in `scripts/ci/shards.mjs` |
| Shard total | the one matrix value (#484), `shardMatrix()` on `.github/workflows/ci.yml` |
| Set check: one record per slot, commit, run, attempt rule, verified, digest, each case exactly once | `reconcile()` in `scripts/ci/e2e-reconcile.mjs` |

`e2e-diagnostics.mjs`, `e2e-reconcile.mjs`, the shard plan and the workflow
jobs are not modified. The only workflow change is the step that runs this
module's tests in `workflow-lint`. Producing receipts in CI is SCENO-INT-08
(#588).

The closed schema is `schemas/intelligence/browser-receipt.v1.schema.json` (SCENO-INT-03,
#583). `validateReceipt()` runs the shared validator (`validate('browser-receipt', doc)` in
`scripts/intelligence/schemas.mjs`) first, reporting its errors as
`CODE at /json/pointer`, then this module's own consistency checks. A writer
refuses to write a document either one rejects.

## Use

```bash
node scripts/intelligence/browser-receipt.mjs receipt test-results/results.json test-results/receipt.json \
  --plan "$RUNNER_TEMP/shard-plan.json" --shard 1 --sha "$GITHUB_SHA"
```

```bash
node scripts/intelligence/browser-receipt.mjs verify receipts/*/receipt.json \
  --sha "$GITHUB_SHA" --run "$GITHUB_RUN_ID" --attempt "$GITHUB_RUN_ATTEMPT"
```

`receipt` reads the run identity from `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT` and
`GITHUB_JOB`. If any of the three is missing or invalid, the run is `null`, and
a receipt with no run cannot pass `verify`.

`verify` takes the shard total from the workflow matrix, never from a receipt.
It takes the commit, run and attempt from its own arguments, which are the
gathering job's trusted context.

| Exit | `receipt` | `verify` |
|---|---|---|
| 0 | written and verified | every slot verified, exact partition |
| 1 | written, not verified (for example a missing report gives an `unavailable` receipt) | not verified; one line per problem |
| 2 | nothing written (bad arguments, invalid commit or repository) | bad arguments, or the matrix cannot be read |

## Receipt

| Field | Content |
|---|---|
| `schema` | `sceno.intelligence.browser-receipt/v1` |
| `repository`, `testedSha` | `owner/name`; 40 lowercase hex |
| `run` | `{ id, attempt, job }` or `null` |
| `shard` | `{ slot, total, planDigest }`, or `null` when the plan is missing, tampered (digest does not match) or the slot is not in it |
| `outcome` | `passed`, `failed`, `incomplete`, `empty` (from `publicDiagnostics`), or `unavailable` (no usable report) |
| `counts` | the eleven `publicDiagnostics` counts, or `null` when unavailable |
| `flaky` | Playwright's flaky count, or `null` |
| `check` | `{ ok, problems: [{ code, id?, file?, line?, reason? }] }`, the codes of `checkReport()` plus `missing-report` |
| `planned`, `completed` | sorted, unique Playwright IDs (`<spec id>\|<project>`); `completed` is limited to planned IDs |

Unknown fields are rejected. A receipt with `check.ok` must have outcome
`passed`, a shard binding, and `completed` equal to `planned`.

A case run twice, or run in a shard that did not plan it, is listed in `check`
(`duplicate-test-id`, `executed-not-planned`). That receipt is unverified, and
the set check reports the slot as `unverified`. The receipt is still written,
so the evidence is kept.

## Set problems

All of `reconcile()`'s codes, unchanged:
- `missing-slot`, `duplicate-slot`, `unexpected-slot`, `unusable-record`;
- `total-mismatch`, `commit-mismatch`, `run-mismatch`, `attempt-mismatch`;
- `unverified`, `unverified-prior-result`, `slot-incomplete`, `digest-mismatch`;
- `duplicated-case`, `missing-case`, `unplanned-case`, `no-cases`.

Codes the receipts add:

| Code | Cause |
|---|---|
| `invalid-receipt` | unreadable, or fails the closed check |
| `repository-mismatch` | receipt for another repository |
| `no-run-identity` | receipt not produced by a workflow run |
| `job-mismatch` | receipt not from `studio-e2e-shard` |
| `no-shard` | receipt without a valid plan binding |
| `all-skipped` | every test in every shard was skipped |
| `no-expected-identity` | the gathering job gave no valid repository, commit, run or attempt |

A partial re-run reuses an earlier attempt's verified receipt, as
`e2e-reconcile` already allows.

## What never leaves the module

Only what `publicDiagnostics()` and `checkReport()` already publish leaves the
module: counts, codes, validated spec file names, line numbers and Playwright IDs.

Test titles, stdout, attachments, annotation paths, skip reasons and error
messages are dropped. The fixtures put private strings in each of those places,
and a test checks that none come out. The CLI requires valid UTF-8 and caps
the raw reporter file at 64 MiB. It reads the shard plan, approved skips, and
each normalized receipt with the stricter evidence parser and a 1 MiB cap.
An oversized raw report yields an unavailable receipt with reason
`report-too-large`.

## Tests

`scripts/intelligence/browser-receipt.test.mjs` runs in `workflow-lint`.

Its fixtures are a two-slot plan and one synthetic Playwright report per slot,
in the shape `scripts/e2e-diagnostics.test.mjs` uses.

Positive cases:
- each slot verifies;
- the set verifies with 5 cases;
- the total comes from `ci.yml`; a one-slot and a gapped matrix behave as expected.

Negative cases:
- missing, duplicate and extra slots;
- a missing report;
- an unapproved skip, an all-skipped set, a case run twice and a case in the wrong shard;
- a missing or tampered plan, and the wrong slot;
- another commit, run, attempt, job or repository;
- a forged assignment whose digest does not match;
- for the closed check: unknown fields, free-text problems, a forged `ok`, an unplanned `completed` ID, unsorted IDs and a short digest;
- every CLI exit code.

## Limitations

- The receipt proves what the shard's own report says. It cannot prove the
  report came from Playwright rather than from a process that wrote the file;
  binding the file to the run is SCENO-INT-06 (#586).
- `run` comes from environment variables, so a local process can set them. Only
  the gathering job's trusted context (`verify` arguments) is authoritative.
- Real-suite evidence is recorded in the pull request, not in fixtures.

## Rollback

Revert the commit. This removes:
- the module, its fixtures and this page;
- the `node --test scripts/intelligence/*.test.mjs` step in `workflow-lint`.

The `workflow-lint` step goes only if no other `scripts/intelligence` test needs
it. No job or gate depends on any of this.
