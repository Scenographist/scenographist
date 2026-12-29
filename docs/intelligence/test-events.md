# Structured test events (SCENO-INT-04, #584)

`scripts/intelligence/test-events.mjs` turns a Vitest JSON report from the
worker suite (`vitest.config.ts`) or the client suite
(`vitest.client.config.ts`) into one `test-events/v1` document. The document is
bound to the repository, the tested commit and, in CI, the run, attempt and job.
It is evidence for the intelligence programme. It does not replace or change any
production CI job: nothing here runs `vitest`, changes its configuration or
reads a job's result.

The closed schema is `schemas/intelligence/test-events.v1.schema.json` (SCENO-INT-03,
#583). `validateTestEvents()` runs the shared validator (`validate('test-events', doc)` in
`scripts/intelligence/schemas.mjs`) first, reporting its errors as
`CODE at /json/pointer`, then this module's own consistency checks. A writer
refuses to write a document either one rejects.
`assertionId()` is the shared one from `schemas.mjs`.

## Use

```bash
npx vitest run --config vitest.client.config.ts --reporter=json --outputFile=test-results/client-vitest.json
node scripts/intelligence/test-events.mjs test-results/client-vitest.json test-results/client-events.json \
  --suite client --sha "$(git rev-parse HEAD)" --repository Scenographist/scenographist
```

| Exit | Meaning |
|---|---|
| 0 | written; the report is internally consistent (`check.ok`) |
| 1 | written; `check.problems` lists why it cannot be trusted as complete |
| 2 | nothing written: bad arguments, no valid tested commit, unreadable or non-Vitest report |

A failing test does not change the exit code. Test outcomes are the content of the
document, not problems with it. Wiring this into CI as a sidecar, and making sure it can never
change a job's result, is SCENO-INT-08 (#588).

## Document

| Field | Content |
|---|---|
| `schema` | `sceno.intelligence.test-events/v1` |
| `repository` | `owner/name` |
| `testedSha` | 40 lowercase hex characters, required; there is no fallback to "HEAD" |
| `suite` | `worker` or `client` |
| `run` | `{ id, attempt, job }` from `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`, `GITHUB_JOB` when all three are valid, otherwise `null` (local run) |
| `counts` | `files`, `assertions`, `passed`, `skipped`, `todo`, `assertionFailures`, `setupFailures`, `setupBlocked` |
| `files[]` | `{ file, outcome }`: outcome `passed`, `failed`, `setup-failure` or `skipped`; sorted by path |
| `events[]` | `{ id, file, titlePath, occurrence, outcome, durationMs }`; sorted by file, then ID |
| `check` | `{ ok, problems: [{ code, file?, id? }] }` |

Unknown fields are rejected everywhere. `file` is repository-relative, ends in
`.test.{ts,tsx,mjs,cjs,js}`, and has no `.` or `..` segment.

### Assertion ID

`a_` followed by the first 32 hex characters of SHA-256 over the suite, the
file and each title in the title path, joined by NUL. The same test keeps its ID across runs, machines, report
order and durations. Renaming the test, its `describe` block or its file, or moving it
between suites, gives it a new ID.

Vitest allows two tests with the same title path in one file. The first keeps
the plain ID. The second and later ones have `occurrence` 2, 3, … and add `#n`
to the hashed parts. Their IDs therefore depend on source order, which is a stated limitation.

### Outcomes

| Event | When |
|---|---|
| `passed` | Vitest status `passed` |
| `assertion-failure` | Vitest status `failed`: the test body ran and failed |
| `skipped` | `skipped`/`pending` in a file whose setup did not fail (`it.skip`, `describe.skip`, `skipIf`) |
| `todo` | `it.todo` |
| `setup-blocked` | `skipped`/`pending` in a file whose setup failed: the test never ran |

| File | When |
|---|---|
| `setup-failure` | Vitest file status `failed` with a file-level error (import error, `beforeAll`/`afterAll` error), or `failed` with no failed test |
| `failed` | Vitest file status `failed`, no file-level error, at least one `assertion-failure` |
| `skipped` | Vitest file status `skipped`/`pending`/`todo`, or `passed` with every test skipped or todo (`describe.skip`) |
| `passed` | otherwise, Vitest file status `passed` |

Vitest 4.1.12 reports the tests of a file whose `beforeAll` threw as
`skipped`, with the error only on the file. Read naively, that setup failure
looks like a skip. Here those tests are `setup-blocked`. A real `it.skip` in
such a file is also reported `setup-blocked`, which over-reports rather than
hides a failure.

**Limit:** when `beforeAll` throws inside a `describe` group, Vitest 4.1.12
marks the file `failed` but gives no error for it. If no other test of the file
fails, the file is a `setup-failure` as above. If one does, the file is `failed`
and the group's tests are reported as `skipped`, like a real skip: the file is
never reported as passed, but the setup failure itself is not visible.

Durations are integer milliseconds for `passed` and `assertion-failure` and
`null` otherwise. A missing duration is `null`, never 0.

## What never leaves the module

The following are dropped:
- failure messages, stack traces and file-level error messages;
- stdout and any absolute path;
- start and end times;
- the Vitest snapshot block.

What remains:
- repository-relative test paths;
- test titles, which come from the source at the tested commit;
- outcomes, integer durations and counts.

A file whose reported path is outside the checkout is dropped. Its path is not
repeated in the problem.

A published title has at most 300 characters and 20 levels. One unusual title
must not cost the evidence of a whole suite, so the writer keeps such a test
under visible text, and the assertion identity uses that text:

| Title in the source | Published as |
|---|---|
| empty, as `it.each([""])("%s")` gives | `(empty title)` |
| direction marks, zero-width spaces, U+FEFF (the evidence reader, #587, refuses them) and control characters | an escape such as `\u200f` |
| over 300 characters | the first 260, then `… (412 characters, 9f86d081884c7d65)`: the length and a digest of the whole, so two long titles stay apart |

A title that is not a string, has a lone UTF-16 surrogate or is over 20,000
characters is refused. The writer redacts recognized sensitive text (#587), and
the markers of `scripts/ci/artifact-check.mjs`, before cutting a title, taking its
digest, computing assertion identities or writing titles. If sensitive text
remains in a required identity field, the writer refuses the document.

The reader caps the raw report at 64 MiB and requires valid UTF-8. Reporter-only
fields, including escaped control characters in failure output, are discarded.

## Failure handling

| Problem code | Cause |
|---|---|
| `empty-report` | no test files at all |
| `unsafe-path` | a reported file is outside the checkout or is not a test file path |
| `unknown-file-status`, `unknown-test-status` | a status this adapter does not know (for example, a future Vitest); the file counts as a setup failure, and the test is left out |
| `invalid-title` | a title that is not a string, has a lone surrogate or is over 20,000 characters, or a path deeper than 20 |
| `count-mismatch` | the report's `numTotalTests`, `numPassedTests` or `numFailedTests` disagrees with the tests it lists (truncated or edited report) |
| `too-many` | more than 20,000 files or 200,000 tests |

The writer reads its output back with the evidence reader and writes nothing
when the reader refuses it.

Inputs over 64 MiB are refused before parsing. A JSON parse error is reported
as a fixed message, because Node's own message quotes part of the input.

## Tests

`scripts/intelligence/test-events.test.mjs` runs in `workflow-lint`, on every
pull request, with `node --test scripts/intelligence/*.test.mjs`.

Its input fixture, `fixtures/test-events/mixed.vitest.json`, is a real Vitest
4.1.12 JSON report of six synthetic test files covering:
- pass, fail, skip, todo and nested tests;
- an import error, a `beforeAll` error and an `afterAll` error;
- `describe.skip`;
- two tests with the same title.

Paths are moved under `/repo`, and messages are replaced with fake secrets that
the test checks never come out. `mixed.events.json` is the golden output.

Negative cases:
- a missing, short or uppercase commit;
- a bad repository, suite or run;
- a non-report input and an empty report;
- paths outside the checkout;
- truncated and edited counts;
- unknown statuses, and control-character or over-long titles;
- for the closed check: an unknown field, a duplicate or forged ID, tampered counts, a `setup-blocked` event in a passed file, a duration on a skip, an occurrence gap, and a contradictory `check`;
- the three CLI exit codes, including a parse error that does not echo the input.

## Limitations

- IDs follow names: a rename looks like one test removed and another added.
- Tests with duplicate titles depend on source order.
- Known ID collision, pinned for `test-events/v2` with #583: a test whose last
  title is literally `#n` (occurrence 1) hashes the same parts as the n-th
  occurrence of its parent's title path. The closed check refuses the
  resulting duplicate ID; the writer does not yet avoid it.
- A real skip in a file whose setup failed is reported `setup-blocked`.
- The opposite can happen when one `describe` group's `beforeAll` throws and
  another test in the same file fails. The file is then `failed`, not a setup
  failure, so the group's blocked tests are reported `skipped` and
  `setupFailures` does not count them. Vitest's JSON gives no cause per group.
  The run still fails.
- `testedSha` is whatever the caller passes. In a pull request run, `GITHUB_SHA` is the merge commit that was actually tested, not the head of the branch.
- Playwright is out of scope: browser receipts are SCENO-INT-05 (#585).

## Rollback

Revert the commit. This removes:
- the module, its fixtures and this page;
- the one `node --test scripts/intelligence/*.test.mjs` step in `workflow-lint`.

No job, gate, configuration or stored data depends on it.
