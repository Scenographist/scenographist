# Commit-pinned engineering evidence graph

The local evidence graph joins the [repository index](repo-graph.md) with [Node coverage and mutation receipts](coverage.md). It uses `scenographist.engineering-graph/v1` alongside the existing static index contract. It has no cloud bindings and does not feed a CI or deployment gate.

## Collect and query

Run with Node 22 and the repository's pinned dependencies installed. Use a trusted commit and dependency-free Node ESM tests.

```sh
sha=$(git rev-parse HEAD)
graph=scripts/intelligence/engineering-graph.ts
target=scripts/intelligence/fixtures/mutation/sample.mjs
suite=scripts/intelligence/fixtures/mutation/sample.suite.mjs

node --import tsx "$graph" collect --commit "$sha" --test "$suite" --mutate "$target" --out engineering-graph.json
node --import tsx "$graph" validate --report engineering-graph.json
node --import tsx "$graph" traverse --commit "$sha" --path "$target" --direction importers
node --import tsx "$graph" impact --report engineering-graph.json --commit <new-full-sha>
```

Repeat `--test` for up to 32 tracked tests. Omit `--mutate` for coverage alone. Mutation selection follows source order with a default budget of 50 and a maximum of 100. These commands write only to stdout or a new `--out` file. The collector records SHA-256 digests of the tool sources it runs against the requested commit. Use the same Node, TypeScript, Python and tool checkout for reproducible comparison.

## Reading the graph

| Field | Evidence |
| --- | --- |
| `graph` | Pinned commit, root tree, file blobs, imports, API declarations, SQL migration symbols, test commands and unresolved static analysis. The evidence profile includes `scripts`, `intelligence-worker` and `tests` alongside the six existing roots. |
| `tool` | Node version and SHA-256 digests of the collector, indexer, coverage runner, mutation runner and loader. |
| `symbols` | Symbol ID derived from the pinned blob, file path, kind, name and declaration line. It stays the same across commits while that path/blob/declaration stays the same. |
| `coverage` | Per-file measured denominators, excluded files and parse/runner problems. Line totals across runs are a lower bound on the union of hit lines. LCOV duplicate names with indistinguishable counters are omitted with `ambiguous-function`. |
| `execution` | Test file, exit status, runtime symbol spelling and exact matching static symbol when one exists. A failed test can still execute a symbol. |
| `mutation` | Baseline status, counts, individual operators, outcomes and exclusion reasons. A load marker establishes that the module replacement was served. A killed result requires an observed named test failure. A file/process/runner failure is excluded. |
| `sensitivity` | Each mutation ID linked to its enclosing top-level declaration when unambiguous. A site outside a declaration retains its file and location. |

`traverse` walks forward imports or reverse importers and identifies where traversal stops at unindexed files. `impact` walks both revisions' static edges so deleted edges still count. It also suggests surviving tests whose earlier function execution touched a changed file, reports out-of-scope changes separately, and marks earlier evidence stale on every commit change. Referenced files outside the indexed roots and changed global inputs conservatively trigger full static invalidation. Results are partial and existing CI selection stays authoritative.

Static imports, observed execution and sensitivity answer different questions. Dynamic imports or runtime-generated routes can escape static resolution. Anonymous and same-name runtime symbols can be ambiguous. JavaScript class and nested function bodies can resolve to a top-level declaration or remain unresolved depending on the evidence source. The index records migration declarations by file and line. It does not infer which runtime query touches a migrated table. Tests without function observations, package behavior, browser/Vitest coverage, runtime SQL semantics and full composed routes are outside the measured evidence.

## Provenance and failures

The collector copies regular tracked blobs directly from local Git into disposable storage. It ignores checkout filters, working-tree edits, untracked content and Git replacement objects. It skips symlinks and gitlinks. Snapshot size and file count are bounded. Test processes inherit a minimal environment and use a disposable home. The collector checks the snapshot for persistent changes between executions and refuses a report if a test changes it.

Tests execute as the local user, so the snapshot is not a security sandbox. Use reviewed code and offline fixtures. Local validation compares the graph, report digests, source locations and derived links with the requested revision. It does not independently attest that a supplied report reflects execution. Keep local reports in the approved evidence channel.

A command failure exits 2 without writing a report. A collected report can include failed tests, a failed mutation baseline with null counts, timeouts, budget exclusions, unloaded mutants or a partial LCOV report. Review those fields before drawing conclusions. Neither a high kill rate nor coverage establishes correctness. Older low-level coverage/mutation commands read their supplied working directory and accept a declared SHA. Use this collector for a pinned snapshot.

To roll back, remove the local report or stop calling the collector. Historical reports and the existing six-root index remain readable. No schema migration, production setting or workflow change is needed.
