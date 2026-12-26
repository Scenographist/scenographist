# CI sidecars (SCENO-INT-08, #588)

Two CI jobs get an advisory step that turns reports they already write into
intelligence records. The step uploads those records as a separate artifact.

| Job | Input (already written by the job) | Records | Artifact |
|---|---|---|---|
| `validate` | Vitest JSON reports `test-results/vitest-worker.json` and `vitest-client.json` | `test-events-worker.json` and `test-events-client.json` ([test-events.md](test-events.md), #584) | `intelligence-tests` |
| `studio-e2e-shard` (each slot) | `test-results/results.json` and the shard plan from `e2e-shards.mjs --plan` | `browser-receipt-<slot>.json` ([browser-receipts.md](browser-receipts.md), #585) | `intelligence-e2e-<slot>` |

Each artifact also holds a `manifest.json` ([manifest.md](manifest.md), #586)
over its records. The manifest digest is written to the job summary.

The code is `scripts/intelligence/sidecar.mjs`. It runs the three adapters as
child processes and passes on their exit codes. It adds no logic of its own to
the records.

## What changed in the workflow

- `validate`: the `npm test` step is spelled out as the same two commands in the
  same order (`npm run test:worker && npm run test:client`). Each also gets
  `--reporter=default --reporter=json --outputFile.json=…`. The default
  reporter's output is the same, and so is the exit code, unless the report
  cannot be written (see Evidence and Limitations).
- Then, in each of the two jobs, three steps run after the job's existing upload:
  1. the sidecar, with `if: always()`, `continue-on-error: true` and
     `timeout-minutes: 3`;
  2. `artifact-check.mjs` on the sidecar output (id `artifact-intelligence`);
  3. `upload-artifact`, pinned like the others, with `if-no-files-found: ignore`,
     `continue-on-error: true` and `timeout-minutes: 3`. It runs only after the
     producer builds a manifest and the artifact security check reports safe.

Unchanged: `ci-gate`, `scripts/ci/gate.mjs`, the gate table, the
`studio-e2e` reconcile job, the job names, triggers and permissions
(`contents: read`), every existing artifact's name and path, and every test.
No `pull_request_target`, no secrets, no `id-token`.

## Failure isolation

| What fails | Effect |
|---|---|
| The tests themselves | Unchanged: the test step fails the job as before. The sidecar still runs (`always()`) and records the failures as content. |
| A report is missing (e.g. `npm ci` failed) | That adapter writes nothing. The sidecar exits 1 or 2, and `continue-on-error` keeps the job's result. |
| An adapter finds a problem (count mismatch, unapproved skip, unverified slot) | The record is still written with `check.ok: false`. The sidecar exits 1, and the job's result is kept. |
| The sidecar hangs | It is stopped at 3 minutes (each child at 2), and the job's result is kept. |
| No run identity or another manifest build failure | There is no readiness output. The guard still scans the directory, and the upload is skipped. |
| The advisory upload fails or times out | The step records the transport failure. The existing test and gate results are kept. |
| `artifact-check.mjs` finds a secret marker, a symlink or an unexpected file in `test-results/intelligence/` | This step has no `continue-on-error`, the same as every other artifact check: a leak fails the job and nothing is uploaded. This is deliberate. Only the sidecar writes that directory, and nothing is required (`require: []`), so a missing record never trips it. A marker in a test title does not trip it either: titles are masked first. |

The step summary carries fixed text, artifact names, exit codes and the digest.
It never carries report text, test messages or stack traces.

## Trust

- **Pull request runs.** In a `pull_request` run, the sidecar, the adapters and
  the workflow are the pull request's own code. The digest in the job summary is
  written by that code, so it says nothing about integrity. A trusted digest
  comes from outside the run: the collector's `expect` channel ([collector.md](collector.md), #595).
- **Push runs.** On a push to `main`, the code is the reviewed `main`, so the
  summary digest is as trustworthy as `main` itself.
- **What the artifacts contain.** The records hold test file paths, titles from
  the source at the tested commit, outcomes, integer durations, counts and
  Playwright ID hashes. They are as public as the repository.

## Use

Each artifact can be checked against a trusted digest with `manifest.mjs verify`
(see [manifest.md](manifest.md)). A full shard set can be checked with
`browser-receipt.mjs verify` (see [browser-receipts.md](browser-receipts.md)).
Locally:

```bash
GITHUB_RUN_ID=1 GITHUB_RUN_ATTEMPT=1 GITHUB_JOB=validate GITHUB_REPOSITORY=Scenographist/scenographist \
  node scripts/intelligence/sidecar.mjs vitest --out /tmp/intel --name intelligence-tests \
  --sha "$(git rev-parse HEAD)" --report worker=test-results/vitest-worker.json --report client=test-results/vitest-client.json
```

Exit: 0 when every record is written, consistent, and the manifest is built;
1 when records were written but one has problems or an input was missing; 2 when
nothing was written.

## Evidence (local, on this branch)

- Vitest 4.1.12, `vitest.client.config.ts`, compared with and without the extra
  reporters:

  | Case | Exit before | Exit after |
  |---|---|---|
  | Passing file | 0 | 0 |
  | Failing probe | 1 | 1 |
  | No matching file | 1 | 1 |

  The JSON report was written in the passing and failing cases.
- `node --test scripts/intelligence/sidecar.test.mjs`: all tests pass (15 on 25 December 2026).
  - If a sidecar step loses `continue-on-error`, the workflow test fails.
  - If the default reporter is dropped from the Vitest step, the workflow test fails.
- Real reports from an earlier full run at 9f0cde6, through the sidecar:
  - Client and worker (1045 + 1922 tests): exit 0, about 1 MB in total.
  - A passing shard 2/2: exit 0.
  - A failing shard 2/2 (183 failed): exit 1, receipt outcome `failed`.
  - `artifact-check.mjs` passes on both outputs.

## Limitations

- Cross-slot verification (`browser-receipt.mjs verify`) is not run in CI. It
  needs every slot's receipt, and the `studio-e2e` reconcile job is
  deliberately left untouched. It belongs to the out-of-run collector
  (#595/#596), which has a trusted digest.
- `device-software` and the other report-producing jobs get no sidecar here.
- The JSON reporter runs inside the required test step. If it cannot write its
  report (a full disk, or a file where `test-results/` should be), Vitest exits
  1 even when every test passed. The job then fails; it never passes wrongly.
- Vitest writes the JSON report only when the run reaches its reporters. A run
  that crashes before that leaves no report, so no test-events record.
- Artifacts are kept for 7 days, like the others.

## Rollback

Revert the PR. That restores `- run: npm test` and removes:
- the six sidecar, check and upload steps;
- the two `artifact-check.mjs` entries;
- `sidecar.mjs`, its test and this page.

The `action-pins` and `artifact-check` tests are reverted with it. No data,
setting or required check depends on these artifacts.
