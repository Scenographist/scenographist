# Check inventory (SCENO-INT-01, #581)

A read-only record of what one revision of the repository tree says about its
own checks. It is evidence for #457 (required checks), #487 (the CI plan) and
#441 (a CI-checked register). It changes no check.

- Generator: `scripts/intelligence/check-inventory.mjs`
- Schema: `schemas/intelligence/check-inventory.schema.json`
  (`https://scenographist.invalid/intelligence/check-inventory-v1`, version 1)
- Input schemas: `schemas/intelligence/check-inventory-claims.schema.json`,
  `schemas/intelligence/check-inventory-settings.schema.json`
- Committed inventory of the baseline: `docs/intelligence/check-inventory.9f0cde6.json`,
  with its claims input `docs/intelligence/check-inventory.9f0cde6.claims.json`
- Tests: `scripts/intelligence/check-inventory.test.mjs`,
  `yaml-subset.test.mjs`, `json-schema.test.mjs`
- Fixtures: `scripts/intelligence/fixtures/int-01/`

Conventions shared with later issues are in [README.md](README.md).

## What it records

| Section | Content | Read from |
|---|---|---|
| `revision` | The commit and how the tree was tied to it (`binding`). | `--revision`, Git |
| `workflows` | Each file under `.github/workflows/`: name, triggers with their filters, permissions, and each job's id, name, `needs`, `if`, `timeout-minutes`, `runs-on`, matrix, step counts, actions, and routing. | The workflow files |
| `actions` | Each distinct `uses:` reference: pin kind (`sha`, `tag`, `branch-or-other`, `unpinned`, `local`, `digest`), the release tag from the trailing comment, and where it is used. | The workflow files, `scripts/ci/action-pins.mjs` |
| `gate` | The `ALWAYS` and `ROUTED` lists, the `needs` of `ci-gate`, and the differences: jobs of `ci.yml` outside the table, table rows without a job, and mismatches with `needs`. | `scripts/ci/gate.mjs` and `ci.yml` of the inspected tree |
| `requiredChecks` | The three checks #457 proposes to require: whether a job reports each, in which workflow, and whether that workflow is path-filtered. Enforcement is `unknown` (see below). | The workflow files, `--settings` |
| `tests` | Every test file, whether a command a workflow executes runs it, the declared gap `NOT_RUN_BY_CI`, undeclared unrun files and stale gap entries. | Functions of `scripts/ci/test-discovery.mjs` |
| `migrations` | D1 migration files (name, size, SHA-256 of the bytes) and Durable Object migrations (environment, order, tag, classes). | `wrangler.toml`, the migration directories |
| `claims` | Issue, session, base commit, branch and scope of each claim. | `--claims` only |
| `findings` | Named observations (below). | All of the above |

Job routing has four fields. `workflowPathFiltered`: a trigger of the workflow
has a `paths` or `paths-ignore` filter. `conditional`: the job has an `if`.
`routed`: that `if` reads `needs.changes.outputs.full`. `gateClass`: the job's
row in the gate table (`always`, `routed`, `gate` for `ci-gate` itself,
`unlisted`, or `not-applicable` outside `ci.yml`).

Keys a section does not carry are named in `otherKeys` (for example `env`,
`outputs`, `concurrency`), so a reader can see that they exist.

## What is unknown

Rulesets, branch protection and required checks are repository settings. They
are not in the tree. For each candidate the inventory says:

```json
"enforcement": { "status": "unknown", "reason": "Rulesets, branch protection and required checks are repository settings. ..." }
```

`docs/ci.md` says `main` was unprotected as of an earlier commit. The inventory
does not repeat that as a fact about this revision: a document is not the
setting.

The export must be for `main`, the branch #457 proposes to protect. An export
for another branch is recorded with its provenance, but every candidate stays
`unknown` with the reason `The owner export is for branch <name>, not main.`

The owner can supply an export with `--settings <file>`
(`check-inventory-settings.schema.json`):

```json
{
  "provenance": { "source": "owner-export", "exportedBy": "repository owner", "exportedAt": "2026-12-19T09:00:00Z", "method": "how it was read" },
  "branch": "main",
  "requiredChecks": [{ "check": "ci-gate", "required": true, "mechanism": "ruleset" }]
}
```

The inventory then records `required` or `not-required` with
`"basis": "owner-export"`, the provenance and the SHA-256 of the file. It is the
owner's statement. The tool does not verify it. A check the export does not
list stays `unknown`. Use a role for `exportedBy`, not an account name.

The committed baseline inventory was generated without `--settings`. All three
enforcement statuses in it are `unknown`.

**Owner export of 2026-12-22.**
[check-inventory.settings.2026-12-22.json](check-inventory.settings.2026-12-22.json)
records what the owner's signed-in browser session read: no rulesets and no
classic branch protection on `main`. No check was required then, so with this file
the inventory reports all three candidates as `not-required`.

- The original export had an empty `requiredChecks` list. That list leaves every
  candidate `unknown`, because the tool does not read an absent check as not
  required. The committed file therefore names the three candidates, each with
  `"required": false` and `"mechanism": "none"`.
- **Superseded the same day.** The export describes 2026-12-22T15:21:03Z. At
  17:45:15Z an active ruleset, `Protect main`, was created. GitHub's API shows
  that it requires a pull request with 0 approvals, and all three candidates
  from GitHub Actions on an up-to-date branch. Use this file only as the record
  from before the ruleset. For the current state, the owner adds a new dated
  export; this one stays.
- The baseline inventory is unchanged: it describes an earlier revision.

```
node scripts/intelligence/check-inventory.mjs . --revision <40-hex sha> --git-objects \
  --settings docs/intelligence/check-inventory.settings.2026-12-22.json
```

## Running it

```
node scripts/intelligence/check-inventory.mjs <tree> --revision <40-hex sha>
  [--git-objects | --asserted-revision] [--claims <file>] [--settings <file>]
  [--generated-at <ISO time>] [--out <file>] [--import | --no-import] [--strict]
```

The inventory goes to standard output, or to `--out`. A one-line summary goes
to standard error. Exit status: `0` written, `1` with `--strict` when there are
findings, `2` on an error.

How the tree is tied to the revision (`revision.binding`):

| Mode | Reads | Binding |
|---|---|---|
| `--git-objects` | The commit's Git objects in the repository at `<tree>`. The work tree is not read. | `git-objects` |
| default, at the top of a Git work tree | Tracked files. `HEAD` must equal `--revision` and no tracked file may be changed, or it stops with `REVISION_MISMATCH`. | `worktree-verified` |
| default, any other directory | Every file under it except `.git` and `node_modules`. | `asserted` |
| `--asserted-revision` | As the default, without the `HEAD` check. | `asserted` |

`asserted` means nothing checked that the files are that commit.

The committed baseline was made with:

```
node scripts/intelligence/check-inventory.mjs . \
  --revision 9f0cde63ad632c58d2c03a0cfa8896b4de8438ce --git-objects --import \
  --claims docs/intelligence/check-inventory.9f0cde6.claims.json \
  --out docs/intelligence/check-inventory.9f0cde6.json
```

No `--generated-at` was passed, so `generatedAt` is `null`. The output has no
clock time and no randomness: the same tree and inputs give the same bytes.

## Findings

A finding is data. The inventory is still written.

| Code | Meaning |
|---|---|
| `GATE_JOB_NOT_IN_TABLE` | A job of `ci.yml` is not in the gate table, so `ci-gate` does not decide on it. |
| `GATE_TABLE_JOB_MISSING` | The gate table names a job `ci.yml` does not have. |
| `GATE_NEEDS_MISMATCH` | The `needs` of `ci-gate` and the gate table differ. |
| `GATE_TABLE_ABSENT`, `GATE_JOB_ABSENT`, `GATE_WORKFLOW_ABSENT` | `scripts/ci/gate.mjs`, the `ci-gate` job or `ci.yml` is not in the tree. |
| `ACTION_NOT_PINNED` | A `uses:` reference is not a full commit SHA (or a local path, or a Docker digest). |
| `ACTION_PIN_PROBLEM` | A problem `scripts/ci/action-pins.mjs` reports, with its `file:line`. An unpinned action gives this and `ACTION_NOT_PINNED`. |
| `TEST_NOT_RUN` | A test file no workflow command runs, and `NOT_RUN_BY_CI` does not list. |
| `TEST_GAP_STALE` | `NOT_RUN_BY_CI` lists a file that is run or is gone. |
| `JOB_TIMEOUT_MISSING` | A job has no `timeout-minutes`. |
| `REQUIRED_CHECK_CANDIDATE_ABSENT` | No job reports a check #457 proposes to require. |
| `REQUIRED_CHECK_NAME_AMBIGUOUS` | More than one job reports a candidate's check name, for example a `pull_request_target` job named `ci-gate`. A required check of that name is satisfied by whichever job reports, so one can stand in for the other. |
| `D1_DIR_UNEXPECTED_FILE` | A file in a D1 migrations directory that is not a `.sql` file directly in it. wrangler does not apply it, so it is named here and not counted. |
| `REQUIRED_CHECK_NAME_MISMATCH` | A job has a candidate's id or name, but GitHub would report a different check name for it: its `name` differs or is an expression, it has a matrix (one check per leg, `<name> (…)`), or it calls a reusable workflow (`<name> / <called job>`, chained through nested calls). An expression in a reported name is shown as `<expression>`. The job never reports the candidate and does not make it present; the message names what GitHub would report. |
| `REQUIRED_CHECK_PATH_FILTERED` | A candidate's workflow is path-filtered. A required check a path filter skips stays pending. |

The baseline has no findings. Seven test files are unrun, and all seven are in
the declared gap `NOT_RUN_BY_CI`.

## Errors

An error stops the run. Nothing is written. The message starts with the code.

| Code | When |
|---|---|
| `BAD_REVISION` | `--revision` is missing or is not 40 lowercase hexadecimal characters. |
| `REVISION_MISMATCH` | The work tree is at another commit, or has a changed tracked file. |
| `TREE_UNREADABLE` | The directory does not exist, or the commit is not in the Git objects. |
| `NO_WORKFLOWS` | No workflow file under `.github/workflows/`. |
| `WORKFLOW_UNPARSEABLE` | A workflow uses YAML outside the subset. The message has the file, the line and the reader's own code. |
| `WORKFLOW_SHAPE` | A workflow parses but is not shaped as expected: a step with neither or both of `uses` and `run`, `runs-on` as a mapping, no `jobs`, a job with both `uses` and `steps`, `needs` naming a job the workflow does not have, a job that needs itself or a cycle of `needs` (GitHub refuses both), or a `timeout-minutes` that is not a positive number or exactly one non-empty `${{ }}` expression (`30m`, `0`, `-5`, `true` and `${{ }}` stop the run). |
| `GATE_TABLE_UNREADABLE` | `ALWAYS` or `ROUTED` cannot be read, or a job is in both. |
| `GATE_TABLE_MISMATCH` | Importing the gate module and reading its source text give different lists. |
| `TEST_GAP_UNREADABLE` | `NOT_RUN_BY_CI` cannot be read. |
| `PACKAGE_JSON_UNREADABLE` | `package.json` is not JSON, or its `scripts` are not strings. |
| `WRANGLER_UNREADABLE` | `wrangler.toml` has a line this reader cannot place, a multi-line string, a migration without a tag, or a migration key it does not read; `migrations` or `d1_databases` is written inline (`migrations = [ { ... } ]`) or as a single `[table]` in the root or an `[env.<name>]` table, or nested in an inline table at any depth (`env = { staging = { migrations = [...] } }`, or `staging = { d1_databases = [...] }` under `[env]`); a key set twice in one table; a `migrations_dir` that is absolute or leaves the tree (`../outside`); or `wrangler.json` or `wrangler.jsonc` is in the tree. Wrangler accepts the inline and JSON forms, and this reader reads none of them, so it stops instead of reporting no migrations. TOML refuses a key set twice, and a directory outside the tree cannot be inventoried. An inline value anywhere outside a `[[migrations]]` or `[[d1_databases]]` table that sets a key named `migrations` or `d1_databases` is refused even when wrangler would not read it; that errs on the closed side. Inside an inline value, a quoted string is read with the escapes wrangler's TOML parser reads (`\xHH`, `\uXXXX`, `\UXXXXXXXX` and the single-letter ones), so `"migr\u0061tions"` counts as `migrations`; any other escape, or a surrogate code point, is refused with its line number. Elsewhere this reader decodes no escapes: an escape in a `[[migrations]]` tag or class name, in a `migrations_dir`, or in a quoted key at the start of a line stops the run, even though wrangler would read it. That errs on the closed side. |
| `CLAIMS_UNREADABLE`, `CLAIMS_INVALID`, `CLAIM_DUPLICATE_ISSUE` | The claims file cannot be read, does not match its schema, has a key twice in one object, or claims one issue twice. |
| `SETTINGS_UNREADABLE`, `SETTINGS_INVALID`, `SETTINGS_PROVENANCE_MISSING` | The settings file cannot be read, does not match its schema, has a key twice in one object, has an `exportedAt` that is not a real time, or states enforcement without a complete provenance. |
| `BAD_GENERATED_AT` | `--generated-at` is not a real UTC time in the form `2026-12-19T00:00:00Z` (`2026-13-45T25:61:61Z` is refused). |
| `OUTPUT_INVALID` | The generated inventory does not match its own schema. This is a defect in the generator. |
| `USAGE` | An unknown option or a missing argument. |

The YAML reader's codes (`UNSUPPORTED_ANCHOR`, `UNSUPPORTED_ALIAS`,
`UNSUPPORTED_TAG`, `UNSUPPORTED_FLOW_MAPPING`, `UNSUPPORTED_MULTILINE_SCALAR`,
`DUPLICATE_KEY`, `BAD_INDENT` and the rest) are listed at the top of
`scripts/intelligence/yaml-subset.mjs`.

## Reuse of existing CI code

- Test coverage uses `testFiles`, `unrun`, `runCommands`, `invokedScripts`,
  `shellCalls` and `trackedFiles` of `scripts/ci/test-discovery.mjs`. The rules
  for what counts as "run" are the ones in that file.
- Pin problems come from `checkAll` of `scripts/ci/action-pins.mjs`.
- The gate table is `ALWAYS` and `ROUTED` of the inspected tree's
  `scripts/ci/gate.mjs`. The declared gap is `NOT_RUN_BY_CI` of the inspected
  tree's `scripts/ci/test-discovery.mjs`.

The two lists are read twice: the module text of the inspected tree is imported
from a `data:` URL, and the same text is read as a literal list without running
it. If both work they must agree (`GATE_TABLE_MISMATCH` otherwise). If the
import fails, the literal reading is used and `source` says `static-parse`.
Importing runs the top level of those two modules, which is code from the
inspected tree. So the default depends on the mode. With `--git-objects` (any
commit, possibly someone else's) nothing is imported unless `--import` is
given. Reading a directory imports by default; `--no-import` turns that off.
Use `--no-import` on a directory you do not trust. The committed baseline was
made with `--git-objects --import`, because the baseline commit is the pinned,
reviewed `main` commit and the import adds the cross-check.

## The committed baseline and its test

`docs/intelligence/check-inventory.9f0cde6.json` describes commit
`9f0cde63ad632c58d2c03a0cfa8896b4de8438ce`. It does not describe later commits,
and later commits do not rewrite it. Three tests keep it honest:

1. **Always.** The file is canonical (re-serialising it gives the same bytes),
   matches the schema, names the baseline revision and the four Session 01
   claims, and calls no check required.
2. **When the baseline commit is in the clone.** The generator reads the
   baseline from Git objects and the result must equal the file byte for byte.
   A shallow clone does not have that commit, so the test reports itself as
   skipped there. `workflow-lint` fetches two commits, so in CI this test runs
   only while the baseline is one of them.
3. **Always, against the current tree.** The generator runs on the tracked
   files with the same revision and claims. Each part is compared only when it
   was computed from the same bytes as in the committed file: a workflow entry
   when the file's SHA-256 is equal, the `gate`, `tests` and `migrations`
   sections when their `inputDigest` is equal, `actions` and `requiredChecks`
   when every workflow file is equal, `findings` when nothing was skipped. A
   part with the same inputs and a different answer fails the test. A part
   whose inputs changed is not compared.

So a later commit that adds a migration, a test or a workflow step does not
break the test, and a change to the generator that alters what it says about
unchanged inputs does. Test 3 also proves the generator can still read the
current tree.

This pull request adds one step to `ci.yml` and three test files. For that
reason, at this pull request's head, test 3 skips the `ci.yml` entry, `actions`,
`requiredChecks`, `gate`, `tests` and `findings`, and compares the other seven
workflow entries, `migrations`, `claims` and the revision.

**What this evidence does not cover after merge.** Test 2 needs the baseline
commit in the clone. `workflow-lint` fetches two commits, so once `main` moves
past `9f0cde6` test 2 is skipped in CI and runs only in a full clone. Test 3
never again compares `ci.yml`, `actions`, `requiredChecks`, `gate`, `tests` or
`findings`, because this pull request changes their inputs. After merge, CI
re-checks only `migrations`, `claims`, the revision and the seven unchanged
workflow entries, and only until those inputs change too. The committed file is
a record of the baseline. It is not a running check of later trees: for that,
generate a new inventory at the commit in question.

To record a new baseline, generate a new file named after the new commit. Do
not overwrite the old one.

## Limitations

- **Settings are not read.** Enforcement is `unknown` or the owner's
  statement. The check names GitHub reports are not confirmed against a real
  pull request (#457 asks for that).
- **Claims are not checked.** The claims section repeats the input file. The
  tool does not read issue comments, branches or pull requests.
- **The YAML reader is a subset.** Anchors, aliases, tags, flow mappings,
  multi-line flow sequences, multi-line plain or quoted scalars, complex keys
  and several documents in one file stop the run. A workflow that starts using
  one of these makes test 3 fail until the reader is extended, with tests. That
  is the intended failure, and it will show in `workflow-lint`.
- **"Run by CI" is static.** It follows `scripts/ci/test-discovery.mjs`: it
  does not know whether an `if:` or a path filter lets a step run, and it does
  not see tests started from inside another program. Playwright specs are not
  counted as test files there.
- **Reported check names.** A candidate matches a job by the name GitHub
  reports: its `name`, or its id when it has no `name`. A job whose id matches
  but whose `name` differs gives `REQUIRED_CHECK_NAME_MISMATCH`. A `name` that
  contains an expression is not evaluated: it is not a fixed check name, so it
  never matches, and a job with the candidate's id and such a name gives
  `REQUIRED_CHECK_NAME_MISMATCH`. A job with the candidate's name that has
  `strategy.matrix` (GitHub reports one check per leg, `<name> (…)`) or that
  calls a reusable workflow with `jobs.<id>.uses` (GitHub reports
  `<name> / <called job>`, with the called jobs read from the tree when the
  call is local) also gives `REQUIRED_CHECK_NAME_MISMATCH` and does not make
  the candidate present. The matrix values themselves are not expanded.
- **Not checked.** Step-level `timeout-minutes` is not read. `container` and `services` images are listed under
  `otherKeys` only; their pins are not checked. A typo in a key name (for
  example `timeout_minutes`) is listed in `otherKeys`, and the job then also
  has `JOB_TIMEOUT_MISSING`.
- **Composite actions** under `.github/actions/` are checked for pins by
  `action-pins.mjs` when they exist, but are not listed as workflows.
- **`wrangler.toml`.** Only `[[d1_databases]]` (`migrations_dir`) and
  `[[migrations]]` tables are read, for the default environment and each
  `[env.<name>]`. The inline forms (also nested inside an inline table), `renamed_classes`, `transferred_classes`
  and `wrangler.json`/`wrangler.jsonc` stop the run. D1 files are the `.sql`
  files directly in each migrations directory; other files there are findings.
  Whether a migration was applied to any database is not known from the tree.
- **The generator's own rules.** Test coverage is computed with the
  test-discovery functions of the checkout the generator runs from, applied to
  the inspected tree.
- **Not a gate.** Findings do not fail CI. `--strict` exists for a caller that
  wants an exit status.

## Rollback

Revert the pull request. That removes the scripts, schemas, fixtures,
documents and the one `workflow-lint` step. Nothing outside the repository
changes.
