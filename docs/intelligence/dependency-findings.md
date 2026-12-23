# Dependency findings and deltas (SCENO-INT-27, #607)

`scripts/intelligence/dependency-findings.mjs` normalizes the two dependency
checks CI already runs (#467) into `dependency-findings/v1` documents, and
compares two of them.

| Source | Input | Read through |
|---|---|---|
| `npm-audit` | `npm audit --json` | `classify()` in `scripts/ci/npm-audit.mjs`, the gate's own outage-versus-finding decision |
| `dependency-review` | the `vulnerable-changes` output of `actions/dependency-review-action` | this module. Only `added` npm changes are findings in this comparison report. A vulnerable addition from another ecosystem makes the document `not-evaluated`. |

Nothing here changes the `npm-audit` job, its `--audit-level=low` threshold,
`dependency-review.yml` or `ci-gate`. #467 stays the authority for the gate.
This module records evidence only and does not upgrade any dependency.

The shared schemas of #583 have no dependency kind, so `validateFindings()` and
`validateDelta()` are the closed checks. Digests use the same canonical JSON as
#583's `recordDigest()`.

## Outage versus finding

A document is either:

- `evaluated`: `findings` (possibly empty) and `counts` per severity, which must
  equal the findings; or
- `not-evaluated`: a `reason`, `findings: []` and `counts: null`. Zero counts
  would read as "clean", so the validator refuses them on an outage
  (`outage-with-counts`).

| Reason | When |
|---|---|
| `registry-unavailable` | npm returned an error code (`ECONNREFUSED`, `ENOTFOUND`, a 4xx or 5xx, …) |
| `no-report` | npm printed no readable report |
| `report-incomplete` | npm counted vulnerable packages that could not all be normalized, or failed with nothing counted |
| `review-unavailable` | the review did not run (the caller says so) |
| `review-output-invalid` | the review output is not a JSON array of changes |
| `unsupported-ecosystem` | the review adds a vulnerable package outside npm, such as a Python package or a GitHub Action, which this module cannot normalize |

## Findings

`{id, package, version, severity, ghsa, url, direct, fixAvailable}`. The ID is
`d_` followed by 32 hex characters of SHA-256 over the package and its advisory
key, joined by NUL. The advisory key is the GHSA ID. For a package npm reports
only through another package, it is `via:<package>`. The source is not part of
the ID, so npm audit and dependency review give the same advisory on the same
package the same ID.

npm lists an advisory once per affected version range. Those entries become one
finding: its ranges are joined with ` || ` and it takes the highest severity.

Advisory titles, summaries, messages and dependency paths are not stored. A
finding keeps a package name, a version or range, a severity, a GHSA ID and the
advisory URL made from that ID. The run's job name must match
`[A-Za-z0-9_-]{1,100}`. The validator refuses anything else.

## Commit-pinned package changes

`dependencyRevisions(root, beforeSha, afterSha)` reads both npm lockfiles
directly from local Git objects. The `sceno.intelligence.dependency-revisions/v1`
receipt records exact lockfile digests, package installs added or removed,
version and direct-dependency changes, and changes to the resolved artifact.
Nested installs retain their lockfile paths. Linked or unsupported entries
stay unknown and cannot be interpreted as removals. Raw registry URLs are kept
out of the receipt.

A dependency-review report describes additions in one PR comparison. It is
ineligible for snapshot deltas, and disappearance across those reports cannot
establish remediation. Two evaluated npm audit snapshots at distinct commits
can produce an advisory delta. Scope, policy and advisory database dates still
need independent evidence to attribute a resolved finding to a particular
patch.

## Delta and remediation

`delta(base, head)` returns `dependency-delta/v1` with sorted `new`,
`persisting` and `resolved` finding IDs. Two documents are comparable only when
both are evaluated npm audit snapshots for the same repository at distinct revisions.
Otherwise `comparable: false` with `source-mismatch`, `repository-mismatch`,
`base-not-evaluated` `head-not-evaluated`, `change-report-only`, or `same-revision`, and every list is empty. A finding
that disappeared because the lookup failed is not resolved.

`withRemediations(delta, repairs)` records `{findingId, resolvedAt, repair}`
for each resolved finding. `resolvedAt` is the head commit, and `repair` is
optionally the digest of a verified #583 repair record supplied by the caller
from qualified evidence. The record must match the repository and both
revisions. A remediation can only name a resolved finding in a comparable
delta. The caller supplies the finding-to-repair association.

## SARIF export

`dependency-sarif.mjs` writes a findings document as SARIF 2.1.0. It accepts
only a document that passes `validateFindings()`, so no registry text can reach
the output.

- Each finding is one result. The rule is its GHSA ID, or `transitive-dependency` for a package affected only through another one. `partialFingerprints` holds the finding ID.
- `critical` and `high` are `error`, `moderate` is `warning`, `low` and `info` are `note`. The npm severity is kept in `properties`.
- The location is `package-lock.json` without a line, because neither source reports one.
- A `not-evaluated` document has `executionSuccessful: false`, the reason as a notification and no `results`. An empty `results` appears only for a completed check that found nothing.

Nothing uploads the file, and no gate reads it.

## Use

```bash
node scripts/intelligence/dependency-findings.mjs audit findings.json --sha "$(git rev-parse HEAD)"
node scripts/intelligence/dependency-findings.mjs review vulnerable-changes.json review.json --sha <head>
node scripts/intelligence/dependency-findings.mjs review - review.json --sha <head> --unavailable review-unavailable
node scripts/intelligence/dependency-findings.mjs delta base.json head.json delta.json
node scripts/intelligence/dependency-sarif.mjs findings.json findings.sarif
```

Arguments after `--` go to `npm audit`. For example,
`-- --package-lock-only` audits a lockfile without installing it. The run
identity comes from `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT` and `GITHUB_JOB` when
all three are valid, and is `null` otherwise.

| Exit | Meaning |
|---|---|
| 0 | written; evaluated (`audit`, `review`) or comparable (`delta`) |
| 1 | written; not evaluated, or not comparable |
| 2 | nothing written: invalid arguments, commit or input document |

## Evidence (actual runs, 19 December 2026)

Base `9f0cde63ad632c58d2c03a0cfa8896b4de8438ce`, Node v22.23.5, npm against the public registry:

- `node --test scripts/intelligence/dependency-findings.test.mjs`: 9 of 9 passed. The suite includes golden output, and an outage run of the real `npm audit` against a closed loopback port.
- `node --test scripts/ci/*.test.mjs`: 123 of 123 passed.
- `audit` at `9f0cde6`: evaluated, 0 findings.
- Every one of the 11 historical `package-lock.json` versions was audited with `--package-lock-only`. All were evaluated, with no `report-incomplete`:

  | Lockfile commit | critical | high | moderate | low |
  |---|---|---|---|---|
  | `32c191e` (first) | 4 | 66 | 64 | 10 |
  | `64cfdc6` | 4 | 66 | 65 | 10 |
  | `86bc7d8` | 1 | 20 | 22 | 5 |
  | `c34f116` and the 7 later versions | 0 | 0 | 0 | 0 |

- Real deltas:
  - `64cfdc6 → 86bc7d8`: 0 new, 48 persisting, 97 resolved.
  - `86bc7d8 → c34f116`: 0 new, 0 persisting, 48 resolved. That commit is "Patch build and test dependency advisories without downgrading Worker runtimes".
- A real outage, `audit -- --registry http://127.0.0.1:9/`: `not-evaluated`, `registry-unavailable`, `counts: null`, exit 1. The delta `86bc7d8 → outage` is `comparable: false` (`head-not-evaluated`), with nothing resolved.

Counts are per finding, so one package with two advisories counts twice. npm's own `metadata.vulnerabilities` counts packages. The two are checked against each other at the package level, and any disagreement gives `report-incomplete`.

Update, 22 December 2026: the two oldest lockfiles (`32c191e`, `64cfdc6`) are now
`report-incomplete`. `npm-audit.mjs` keeps at most 20 entries per package, and a
package there reaches that limit, so its list may be cut short. `86bc7d8` gives
the same 48 findings as above, and its SARIF has 48 results.

## Limitations

- Findings depend on the advisory database at the time of the lookup. The same lockfile audited on another day can give a different document, which is why each document carries its commit and its own digest.
- Dependency review covers only what a pull request adds, and only `npm` changes. A review that adds a vulnerable Python package or GitHub Action is `not-evaluated`, not clean; read the review itself.
- `fixAvailable` comes from npm and is `null` for dependency review.
- No real `dependency-review` output was available: it exists only inside a pull request run. The review path is covered by fixtures that follow the action's documented output shape.

## Failure handling and rollback

Invalid input exits 2 with a fixed message and writes nothing. To roll back,
revert the commit that adds the module, its test, its fixtures and this page.
The CI step `node --test scripts/intelligence/*.test.mjs` is the same line as
in #641, #642 and #652, and runs offline fixtures only. The outage test uses a
closed loopback port.
