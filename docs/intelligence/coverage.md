# Coverage and mutation intelligence (SCENO-INT-26, #606)

Two offline modules with no npm dependencies:

| Module | Question | Claim recorded |
|---|---|---|
| `scripts/intelligence/coverage.mjs` | Which code did each test file execute? | `execution-only` |
| `scripts/intelligence/mutation.mjs` | Would the tests notice if this code changed? | `test-sensitivity-only` |

Neither says the code is correct. Neither document has a field for
correctness, and both closed validators refuse one. A fully covered file can
still have tests that notice nothing. The `npm-audit.mjs` result below has 100%
line and function coverage and 10 surviving mutants.

The shared schemas of #583 have no coverage or mutation kind, so
`validateCoverage()` and `validateMutation()` are the closed checks. Digests use
the same canonical JSON as #583's `recordDigest()`. Symbols are `<file>#<function>:<line>` until SCENO-INT-23 (#640)
provides graph symbol IDs to reconcile with. Assertion-level mapping waits on
SCENO-INT-04 (#641). This module maps test **files** to symbols.

**Scope:** `node --test` suites (`scripts/**`). For the client Vitest suite and
Chromium, see [client source coverage](source-coverage.md). Worker tests are out
of scope: no Vitest coverage provider (`@vitest/coverage-*`) is installed, and
adding a dependency is an owner decision. Stryker is not used, for the same
reason.

## Coverage

`coverage.mjs` runs each test file **alone** with Node's built-in coverage:

```bash
node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=<tmp> <test-file>
```

It parses the LCOV. `DA`, `FN` and `FNDA` records are recounted and compared
with the `LF/LH/FNF/FNH` summaries, and any disagreement is a problem, not
trusted.

| Field | Content |
|---|---|
| `schema`, `claim` | `sceno.intelligence.coverage/v1`, `execution-only` |
| `repository`, `sha` | `owner/name`; 40 hex characters |
| `tool` | `{name: "node-test-coverage", version}` (the Node version) |
| `tests[]` | `{testFile, exitCode, symbols}`: the functions the file executed; `exitCode` `null` on a timeout |
| `files[]` | `{file, lines {found, hit}, functions {found, hit}, unexecuted}`: `unexecuted` lists the symbols no test file ran |
| `exclusions[]` | `{file, reason}`: `test-file`, `dependency` (`node_modules`), `outside-repository` |
| `problems[]` | `test-file-failed`, `coverage-missing`, `denominator-changed`, summary mismatches, malformed records |
| `digest` | SHA-256 of the canonical document without `digest` |

`testsForSymbol(doc, symbol)` gives the reverse map. Function hits are exact
per function. Line hits are merged across test files by maximum per file, which
is a lower bound of the union.

**Branches are parsed and checked but not recorded.** Node's branch
denominators differ between identical runs. Four runs of
`scripts/ci/npm-audit.test.mjs` gave `BRF` 97, 94, 99 and 94, with `BRH` 88
each time, so they cannot be a deterministic receipt. Node also numbers
anonymous functions in the order V8 finds them, which varies. They are
recorded as `anonymous` at their line, and anonymous functions sharing a line
are one symbol.

For the commit-pinned collector and symbol graph, see [engineering evidence graph](engineering-graph.md).

## Mutation

`mutation.mjs` applies one operator at a time at every site a small lexer
finds. The lexer skips comments, strings, template text, regular expressions
and property names (`x.true`, `{ true: 1 }`).

| Group | Replacements |
|---|---|
| equality | `===` ↔ `!==`, `==` ↔ `!=` |
| relational | `<` → `<=`, `<=` → `<`, `>` → `>=`, `>=` → `>` |
| logical | `&&` ↔ `||` |
| boolean | `true` ↔ `false` |

Each mutant is loaded in place of the target by `mutation-loader.mjs`, a
module `load` hook added through `NODE_OPTIONS=--import`. The working tree is
never written to, and child processes the tests spawn load the same mutant.
The baseline (no mutant) must pass first. If it fails, nothing is mutated:
`baseline: "failed"`, `counts: null`.

Denominators are explicit and checked:

```
generated = excluded + tested
tested    = killed + survived + timedOut
```

Exclusions have a reason. `invalid-syntax` means the mutant does not parse
(`node --check`). `budget` means the mutant is beyond `--max`, chosen by source
position so the selection is deterministic. In `sceno.intelligence.mutation/v2`,
`not-loaded` means the test run did not receive the replacement and
`runner-error` means the runner did not report a usable named-test outcome.
Both count as excluded. The v1 documents remain valid as historical reports.
Each mutant records `{id, line,
column, original, replacement, outcome, exclusion}`. No score is stored; a
reader computes one from the denominators.

A survivor is a change the tests did not notice. It can be a gap in the tests
or an **equivalent mutant**, one that cannot change behaviour. The fixture has
two equivalent mutants (`clamp`: `x < lo` and `x <= lo` return the same
value). Survivors are leads for a person to read, not bugs.

### Vitest suites

`vitest-mutation.ts` applies the same replacements to a TypeScript module and
runs the client (jsdom) or Worker (workerd) tests:

```bash
node --import tsx scripts/intelligence/vitest-mutation.ts client --commit "$(git rev-parse HEAD)" --target client/src/lib/lod-core.ts --out mutation.json client/src/lib/lod-core.test.ts
```

- Sites come from the TypeScript syntax tree, so types and generics are skipped.
- A Vite plugin serves the mutant. No file in the checkout is written, and an
  edited checkout is refused.
- A mutant is `killed` only when a named test fails. If the test file does not
  load, no test ran, and the mutant is excluded as `runner-error`.
- The document is `sceno.intelligence.vitest-mutation/v1`, with the same claim
  and denominators as above.

| Target and tests, main at `6a23bf2d` | Tested | Killed | Survived |
|---|---|---|---|
| `client/src/lib/lod-core.ts`, its own test file (client) | 38 of 38 | 13 | 25 |
| `shared/lens/games/collision.ts`, `lens-games.test.ts` (Worker) | 18 of 18 | 7 | 11 |

For `lod-core.ts` the same tests execute 56 of 61 statement lines, by the
source coverage count, and still miss 25 of 38 changes. Execution is not checking.
Some survivors may be equivalent; they were not sorted by hand. One killed and
one surviving mutant were repeated by editing the file, with the same results.

An independent review sorted the 25 `lod-core.ts` survivors: 22 are real gaps
and 3 change nothing observable. #945 adds tests for them.

The `collision.ts` row is for the version at `6a23bf2d`. #867 made that file
longer; the same review measured 11 of 29 killed and 18 survived afterwards.
A survivor here does not mean that nothing notices the change: the collision
oracle runs under `node --test`, which this tool does not start.
Each mutant takes two to eight seconds, so this is not a CI step.

## Use

```bash
node scripts/intelligence/coverage.mjs coverage.json --sha "$(git rev-parse HEAD)" scripts/ci/changes.test.mjs scripts/ci/shards.test.mjs
node scripts/intelligence/mutation.mjs mutation.json --sha "$(git rev-parse HEAD)" --target scripts/ci/changes.mjs scripts/ci/changes.test.mjs [--max N]
```

| Exit | coverage | mutation |
|---|---|---|
| 0 | written, no problems | written, no survivors |
| 1 | written with problems (for example a failing test file) | written with survivors, or the baseline failed |
| 2 | nothing written | nothing written |

## Evidence (actual runs, 19 December 2026)

Base `9f0cde63ad632c58d2c03a0cfa8896b4de8438ce`, Node v22.23.5:

- `node --test scripts/intelligence/*.test.mjs`: 15 of 15 passed. The suite includes real coverage and mutation runs over `fixtures/mutation/sample.mjs`, which has 7 mutants: 1 killed, 6 survived, each survivor with its stated reason.
- `node --test scripts/ci/*.test.mjs`: 123 of 123 passed.
- Coverage of three real CI script suites. Six runs gave byte-identical documents (SHA-256 `e7603740…88961`):

  | File | Lines | Functions | Unexecuted |
  |---|---|---|---|
  | `scripts/ci/changes.mjs` | 92/104 | 5/6 | `main:91` (run only as a CLI) |
  | `scripts/ci/npm-audit.mjs` | 156/156 | 22/22 | none |
  | `scripts/ci/shards.mjs` | 118/118 | 16/16 | none |

- Mutation of real CI scripts. Two runs on `changes.mjs` were byte-identical.

  | Target | Generated | Excluded | Killed | Survived | Timed out |
  |---|---|---|---|---|---|
  | `scripts/ci/changes.mjs` | 23 | 0 | 18 | 5 | 0 |
  | `scripts/ci/npm-audit.mjs` (about 50 s) | 46 | 0 | 36 | 10 | 0 |

  `npm-audit.mjs` is fully covered by lines and functions, and still has 10 survivors:
  - `29:18`, `29:47`, `37:143`, `44:11`, `57:24`, `81:72`, `83:50`, `93:28`, `119:32`;
  - `148:21`, the CLI entry guard.

  Three of the five `changes.mjs` survivors are inside `main()`, which coverage reports as unexecuted. The two signals agree.

These results describe test sensitivity on this commit. They were not used to
change any test or any CI threshold.

## Limitations

- Code that a test runs only in a child process (for example a CLI started with `spawn`) is not in the parent's coverage. Mutants there are still loaded, because `NODE_OPTIONS` is inherited.
- The operator set is small and syntactic. Arithmetic, return values and removed statements are not mutated.
- Equivalent mutants are not detected automatically.
- A timeout counts as `timedOut`, not as killed. The default limit is 60 s per run.
- The mapping is per test file, not per assertion. Per-assertion mapping needs #641's IDs and one run per assertion.
- Worker tests are not covered. The client suite is measured by [source-coverage.ts](source-coverage.md).

## Failure handling and rollback

Invalid arguments exit 2 with a fixed message, and nothing is written. A failed
baseline mutates nothing. The source file is never modified: the test suite
checks that the bytes are unchanged after a run.

To roll back, revert the commit that adds `coverage.mjs`, `mutation.mjs`,
`mutation-loader.mjs`, their tests, `fixtures/mutation/` and this page. The CI
step `node --test scripts/intelligence/*.test.mjs` is the same line as in
#641, #642, #652 and #654. These tests add about 2 s and run only the fixture
module, never the CI scripts above.
