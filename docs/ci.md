# CI routing and the merge gate

`.github/workflows/ci.yml` runs one workflow, `CI`, on every pull request and
on every push to `main`. The dedicated workflows (design acceptance, draw input,
experience geometry, Experience Studio, review walkthrough) are separate and are
not covered here.

## One always-reported check: `ci-gate`

`ci-gate` runs on every CI run (`if: always()`), needs every other job, and
fails unless each job ended as this table allows (`scripts/ci/gate.mjs`):

| Job class | Jobs | Full route | Prose route |
|---|---|---|---|
| always | `changes`, `npm-audit`, `workflow-lint`, `studio-e2e` | success | success |
| routed | `mvr-interop`, `validate`, `studio-e2e-shard`, `cad-readback`, `export-parsers`, `receiving-blender`, `receiving-blender-artifact` (follows `receiving-blender`), `publication-readback`, `sam3d-cpu`, `sam3d-container-check`, `deployment-preflight` | success | success or skipped |

Every other outcome fails the gate:
- `failure` or `cancelled` from any job;
- a routed job skipped on the full route;
- an always job skipped at all;
- a job missing from `needs`, or a job the table does not name;
- an unknown route: `changes` not successful, its `full` output not `true`/`false`, or a prose route on a push.

`scripts/ci/gate.test.mjs` checks each cell, plus the CLI exit codes. It also
reads `ci.yml` to confirm three things:
- the gate needs exactly the jobs in the table;
- every routed job carries `if: needs.changes.outputs.full == 'true'`;
- every job has a `timeout-minutes`.

A job added to `ci.yml` without updating the table fails that test.

**A replaced run ends sooner.** A new push cancels the run of the last one, and
its own run starts only when that one has ended. Jobs with `if: always()` still
wait for a runner in a cancelled run. In 200 pull request runs up to 25 December
2026, 30 of 65 replaced runs held back the next one for more than 20 minutes.
`studio-e2e` and `receiving-blender-artifact` therefore use `!cancelled()`: they
still run after a failure, and on the full route the gate fails if they did not
run. `ci-gate` keeps `always()`, because GitHub counts a skipped required check
as passed.

The existing check names are unchanged. A skipped routed job still reports its
own check, as "skipped". `studio-e2e` still passes only when every shard passes,
or when both were skipped on the prose route.

## Browser shards: one count, verified reports, reconciled results

- **One shard count** (#484). The `shard` matrix of `studio-e2e-shard` is the
  only place the count is written. Discovery, the `--shard` denominator and
  the summary label read `strategy.job-total`. `PWTEST_SHARD_WEIGHTS` must
  hold one weight per slot.
  - `scripts/ci/shards.test.mjs` (in `workflow-lint`, every pull request)
    checks the current `ci.yml` and fails altered copies: a matrix slot
    removed, the denominator changed to 2, a literal discovery count, a wrong
    weight count, a matrix `include`, `exclude` or second dimension, and
    `PWTEST_SHARD_WEIGHTS` set anywhere but the job's `env`.
  - The matrix and the weights are still two literals that this check holds
    together, not one generated value. Generating both from one value needs a
    matrix built by an earlier job; that is an open owner decision.
  - `scripts/e2e-shards.mjs <total>` has no default total and stops before any
    test runs when the weight count differs.
- **A shard that ran nothing fails** (#464). `scripts/e2e-diagnostics.mjs` now
  exits 1, with one `::error::` line naming each cause:
  - `missing-report`, `empty-suite`, `all-skipped`, `duplicate-test-id`;
  - `unapproved-skip`: a skip whose spec file and reason are not in
    `scripts/e2e-approved-skips.json`. To approve a new opt-in skip, add its
    file, exact reason and `max` there;
  - `skip-count-exceeded`: more cases skipped for an approved reason than the
    entry's `max` (the number the full suite skips today). A new test that
    takes an approved reason fails until `max` is raised;
  - with `--plan <file> --shard <slot>` (the plan comes from
    `scripts/e2e-shards.mjs <total> --plan <file>`): `planned-not-executed`,
    `executed-not-planned`, `shard-mismatch`, `plan-missing`, `plan-invalid`.

  The draw-input, Experience Studio and review-walkthrough workflows call the
  same script without a plan, so the first six causes apply there too.
- **The shards are reconciled** (#483). Each shard's
  `public-summary.json` carries a record: commit, run, attempt, slot, the
  digest of the complete assignment, and the ids it planned and completed
  (Playwright id hashes; no titles). `studio-e2e` downloads them all and runs
  `scripts/ci/e2e-reconcile.mjs`, which passes only when:
  - there is one record per matrix slot;
  - every record is for this commit and run, and verified by its own shard;
  - every digest is the same, and the planned ids reproduce it;
  - every planned case was completed exactly once. A duplicated or missing
    case is named by id.

  A partial re-run passes with the earlier shard's verified record from the
  same run. A record that is unverified, from a later attempt or from another
  run fails; re-run every shard. The documentation-only skip is unchanged.
  Observed locally on 13 December 2026 (not in GitHub Actions): the full
  suite listed 312 cases, planned 126 and 186, and ran as two shards in 15.0
  and 19.4 minutes: 117 and 181 passed, 9 and 5 skipped, all approved. Both
  reports verified against the plan and reconciled, also with one shard's
  record marked as a later attempt.
  Not yet observed in GitHub Actions: a run of these jobs, and whether
  `download-artifact` returns the earlier attempt's artifact on a partial
  re-run. If it does not, the step fails with `missing-slot` and every shard
  must be re-run.

## Routing: which pull requests skip the heavy jobs

The `changes` job checks out the pull request merge commit with
`fetch-depth: 2`. It then diffs the commit against its first parent, the base
branch, with `git diff --raw -z --no-renames` (`scripts/ci/changes.mjs`). The
route is **prose** only when every entry meets all of these:

- the path matches `docs/**/*.md`, but is not under `docs/receiving/` (receiver
  `--expect` baselines) or `docs/contracts/` (JSON imported by Worker tests);
- the file is a regular file (mode `100644`) on both sides: no symlink,
  executable or submodule;
- the status is add, modify or delete.

Anything else is **full**:
- any other path, including top-level or package READMEs, `.github/`,
  `docs/*.json` and `docs/devices/*.csv`;
- an empty or unparseable diff;
- a checkout that is not a two-parent merge;
- an error;
- any event other than `pull_request`.

Every push to `main` is full. A rename is a delete plus an add, so both paths
must be prose. `scripts/ci/changes.test.mjs` has the fixtures:
- prose edits;
- the negative cases: receiving baselines, contract fixtures, unknown paths,
  mixed changes, renames out of or into `docs/`, and modes;
- an end-to-end run on real merge commits in a temporary repository.

No file outside `docs/` reads `docs/**/*.md` as data. Before widening the
pattern, search for readers again:

```bash
git grep -nE "docs/" -- ':!docs' ':!*.md'
```

## Other jobs

- `npm-audit`: `npm audit --audit-level=low` on its own job, moved out of `validate`.
  - The tests in `validate` finish whatever the advisory lookup says.
  - A registry or advisory failure is a job failure, and so a gate failure.
  - `scripts/ci/npm-audit.mjs` runs the command and exits with npm's status;
    the threshold is unchanged. Its step summary has three separate lines
    (#467): registry / advisory lookup (available or unavailable, with the
    error code), audit findings (counts by severity, or "not evaluated" on an
    outage) and a pointer to dependency review for new dependencies. npm
    exiting 0 without a readable report fails closed.
  - `--json` output is not echoed. The summary, which is also the job log,
    lists per package the severity, affected range, advisory title and link,
    dependency path and fix; on an outage npm's stderr is printed, each line
    prefixed `npm stderr:`.
  - `scripts/ci/npm-audit.test.mjs` covers the three outcomes, including the
    real CLI against a synthetic registry on 127.0.0.1 (503 outage, one
    synthetic vulnerable dependency, and the same dependency with no advisory).
    It also fails if the job's run line is anything but the wrapper.
- `validate` also runs the device collector tests
  (`scripts/device/collector.test.mjs`, 3) and the study scoring tests
  (`scripts/study/score.test.mjs`, 21), which no job ran before (#463).
- `scripts/ci/test-discovery.test.mjs` (in `workflow-lint`) fails when a
  tracked test file (`*.test.{mjs,cjs,js,ts,tsx}`, `test_*.py`, `*_test.py`)
  is run by no workflow command.
  - Counted as run: a `run:` step, or an npm script reached from one, that
    calls `node --test <path>`, `python <file>`,
    `python -m unittest discover -s <dir>` or `vitest run` (the `include`
    globs of its config). The same commands inside a shell script that such a
    step runs with `bash <file>.sh` count too, followed into the scripts it
    runs in turn; `$here` is read as the script's folder when the script sets
    it with `here=$(cd "$(dirname "$0")" && pwd)`.
  - Not counted: a `paths:` filter, a comment, a step name, an npm script no
    workflow calls.
  - Not checked: whether a job's `if:` or a trigger's `paths:` lets the step
    run for a given change. Playwright specs are covered by the shard plan
    instead.
  - Known gap, listed as `NOT_RUN_BY_CI` in `scripts/ci/test-discovery.mjs`:
    the seven `native/**/*.test.ts` files run in no job. Locally,
    `node --import tsx --test native/render/*.test.ts native/agent/*.test.ts`
    reported 108 tests, 107 passed, 1 skipped. Adding them to CI is an open
    owner decision; the check fails if the list goes stale.
- `workflow-lint`:
  - sets up Node 22 and Python 3.13 (pinned actions), so the tests below do
    not depend on the runner image's Node and npm;
  - runs `node --test scripts/ci/*.test.mjs`;
  - runs `node scripts/ci/action-pins.mjs` (see Action pins below);
  - runs `bash scripts/ci/draw-specs.sh` on every pull request. A spec that
    opens `/draw` but is not selected, and so is missing from the paths of
    `draw-input.yml`, fails here;
  - runs actionlint 1.7.12 over every workflow. The module comes through the
    Go proxy and is verified against the Go checksum database. In this step
    shellcheck and pyflakes stay off: it checks syntax and expressions only;
  - runs `node scripts/ci/script-lint.mjs` (see Script lint below).
- Build-size report (#497), advisory: one step in `validate`, after
  `npm run build`, runs `node scripts/ci/build-size.mjs ci`.
  - It builds the client again into `test-results/build-size/` with
    `vite build --manifest --outDir …` and runs a Wrangler dry run there. The
    flags are on the command line, so `vite.config.ts` and `dist/public` are
    unchanged (the build with the manifest was byte-identical apart from
    `.vite/manifest.json` at `c629d6e`) and the same command measures the base.
  - Base: on a pull request, the first parent of the checked-out merge
    commit (the base branch tip this run was merged into; the event's
    `pull_request.base.sha` can be older, and what landed on the base branch
    since would then be counted as the pull request's change). On a push, or
    when the head is not a two-parent merge, `BASE_SHA` (the event's base or
    previous commit). The base is fetched if absent and built the same way in
    a temporary worktree. With the same
    `package-lock.json` the installed `node_modules` is hard-linked, otherwise
    `npm ci` runs there. If the base cannot be built the summary says
    **No comparison** and lists this build's sizes.
  - Rows, each with raw and gzip (level 9, per file) bytes: all client files;
    client JS and CSS; startup and lazy for the route entries landing (the
    HTML entry), Studio (`src/pages/studio.tsx`) and Review
    (`src/pages/review.tsx`); the Worker dry-run bundle without its source map.
    - Startup is the static-import closure from the manifest. Lazy is what
      those chunks reach through a dynamic import, without walking into another
      measured route's page, minus the startup files.
    - A script that a chunk loads by address, such as the PDF reader's worker,
      counts with that chunk, so it is lazy when the chunk is.
    - A shared file is counted once per row. Images, fonts, wasm and the PDF
      reader's character maps count in "all client files" only.
  - A row is flagged only when it grew by more than both 8 KiB and 2%.
  - It never fails the gate: the script exits 0 on every path, the step has
    `continue-on-error: true` and a 3-minute bound, and the script stops
    building after 2 minutes. `continue-on-error` does not cover the job's own
    35-minute bound: with the slowest finished `validate` run (24.9 min) the
    step leaves at least 7.1 min. Rollback: remove the step.
  - `scripts/ci/build-size.test.mjs` runs in `workflow-lint` with synthetic
    manifests and the manifest shape of `c629d6e`. It also runs the `ci`
    subcommand end to end in a synthetic git repository with stand-ins for
    vite, wrangler and npm (merge commit with a stale event base, push, no
    base, another lockfile, failed dry run, spent budget, shallow clone), and
    checks the step's `env` and bounds in `ci.yml`.
  - Not yet observed on GitHub: the step has only run locally and in that
    synthetic repository. Check the first pull-request run's summary (base
    commit shown, time taken).
  - Measured at `c629d6e` (local, Node 22): Studio startup 2,987,072 raw /
    922,144 gzip; Review startup 2,141,858 / 609,445; landing startup
    1,101,734 / 324,482; Worker 2,868,838 / 652,192. Both builds and the
    comparison took 24 s (36 s in a later local run).
- Bounds, set from the latest 21 completed CI runs (2026-12-10). Max is the
  longest observed duration:

  | Job | Max | Bound |
  |---|---|---|
  | `validate` | 24.9 min (45 successful runs, 27 and 28 December 2026) | 35 |
  | `sam3d-cpu` | 0.32 min | 5 |
  | `sam3d-container-check` | 0.45 min | 5 |

  Other jobs keep their existing bounds.
- Unchanged:
  - local-only Wrangler dry runs;
  - the restore drill in `deployment-preflight`. Since #473/#474 that job also runs the drill cases (`scripts/drills/restore-local.cases.ts`) and installs Chromium for the release smoke's browser step; its bound is 20 minutes;
  - the CPU-only SAM3D jobs and the BuildKit `--check`;
  - the receiver job steps.

## Test stability (CI audit of 13 December 2026)

Test-side changes only, apart from one `data-testid` on the toast description.
Retries stay at zero and no rate limit changed.

- **One visible notification (#458).** The toast description carries
  `data-testid="toast-description"`. Radix's live-region copy of the text has no
  marker, so `tests/e2e/tasks-move-menu.spec.ts` asserts exactly one marked,
  visible match and separately that the live region announced the text. A second
  case puts two visual errors on screen and expects the assertion to fail.
  The old `getByText(...).toBeVisible()` was the assertion that matched both
  copies, so it is replaced, not kept: there was no separate live-region
  assertion before, and the announcement check (a `MutationObserver` on the
  status regions) is new. The toaster shows one toast at a time, so the second
  visual error in the control is a DOM copy of the first toast.
  `client/src/components/ui/toaster.test.tsx` checks the marker and the
  announcement without a browser.
- **Scene reads (#459).** `tests/e2e/scene-read.ts` checks status, JSON content
  type, scene id and the `objects` array before a Field Studio case compares a
  scene. A failure reads `scene read failed: <category>`, with a status code or
  type name at most; never a body, an id or a header value (a wrong content type
  is reported as no content type, an HTML response or another content type). The
  first case in `field-studio.spec.ts` injects a 401, a 429, a wrong scene id and
  a valid but altered scene; the last one passes the helper and fails at the
  comparison. The second case runs the real fixture and then answers its scene
  read with an injected 401, so the fixture cannot go back to casting.
- **Registration pacing (#460).** `tests/e2e/registration-pacing.ts` reserves
  each registration slot under a lock in
  `$TMPDIR/scenographist-e2e-registrations-<host>-<port>.json`, so a restarted
  Playwright worker keeps the 7 s spacing on the same local server. `RL_AUTH`
  stays 10 per 60 s. A refused registration fails at once, naming the limiter:
  the fixture asks `/api/health`, which spends only `RL_DEFAULT`, so a refused
  health read means `RL_DEFAULT` and a served one means `RL_AUTH`.
  `brief-draft-recovery.spec.ts` and `mcp-oauth.spec.ts` take slots from the same
  ledger. `scripts/e2e-registration-pacing.test.mjs` (in `validate`) starts
  fixture processes back to back with controlled time; a ledger left by an
  earlier server on the same port costs one spacing at most. The same file
  holds the lock while a reservation waits, races eight processes for 1200
  slots, and loads the real `fixture-auth.ts` in a process of its own to check
  that `fixtureOwner` and `authSlot` use the ledger of the configured port.
  `worker/test/rateLimit.test.ts` alternates registration and login and expects
  the eleventh request to be the first refused: one budget, still 10.
- **Worker test phases (#461).** The 60-mesh review case prints
  `[review 60-mesh] seed … ms, request … ms, assertion … ms (183 of 183 responses)`,
  and on a failure the same line with the phase it stopped in. All 183 responses
  are checked by count and status; a non-200 fails as
  `review load contract: …` with its position. Measured on a 4-core host on
  2026-12-13: seed 123 to 288 ms, request 852 to 1790 ms, assertion 0 to 1 ms,
  alone and inside the full Worker suite (eleven runs). Both 60-mesh cases
  have a 15 s limit, set from CI on 24 December 2026: in 36 finished `validate`
  jobs the refused-read case took 1.3 to 3.6 s, and on two slower runs it passed
  the default 5 s and failed (5.5 s and 6.4 s) with nothing wrong. The same goes
  for the access matrix's owner pass, two requests for every owner route: 1.4 to
  4.0 s in 31 jobs, and 5.3 s in the same slow run. These cases check
  statuses, not speed. If CI's printed phases come near 15 s, look for a slower
  product path first.
  Vitest hides console output of passing tests when it detects an AI agent
  environment; CI and a plain terminal show the line.

## Owner decisions

1. **Require the three merge checks.** The owner can require `ci-gate`,
   `design-coverage` and `experience-geometry` from GitHub Actions after
   rehearsing the rule. The [21 December qualification](ci-qualification-2026-12-21.md#main-branch-rules--457)
   records the exact setup, preview checks and rollback.
2. **Main push supersession.** A newer push used to cancel the run of the one
   before it on `main` too. On 25 December 2026, 94 of its latest 100 runs were
   cancelled; 4 passed and 1 failed. Only pull requests cancel a running run now.
   - On `main` the running one finishes. GitHub keeps only the newest waiting
     run, so commits merged in between still have no run of their own.
   - One run at a time, as before. A new tip can wait for the run ahead of it.
   - A run for every commit needs a group per commit, for example
     `ci-${{ github.event_name == 'push' && github.sha || github.ref }}`, at
     about 41–45 job-minutes per extra push. That is still the owner's choice.
3. **Full-SHA enforcement.** After the pins below land, the owner can turn on
   "Require actions to be pinned to a full-length commit SHA" in Settings →
   Actions → General, and confirm in Settings → Code security that Dependabot
   version updates and the dependency graph are on. Neither setting was
   readable or changed from this session.
4. **Dependency review as a required check.** `dependency-review` is advisory
   today. Requiring it is a branch-rule decision.

## Action pins (#466)

Every `uses:` in `.github/workflows/` is a full commit SHA with the release tag
as a trailing comment, and every `actions/checkout` sets
`persist-credentials: false` (no step pushes, fetches again or reads a private
submodule). Resolved from upstream on 2026-12-13 with `git ls-remote --tags`;
each major tag is a lightweight tag on the same commit as the release named:

| Action | Was | Commit | Release |
|---|---|---|---|
| `actions/checkout` | `v4` | `11d5960a326750d5838078e36cf38b85af677262` | `v4.4.0` |
| `actions/setup-node` | `v4` | `49933ea5288caeca8642d1e84afbd3f7d6820020` | `v4.4.0` |
| `actions/setup-python` | `v5` | `a26af69be951a213d495a4c3e4e4022e16d87065` | `v5.6.0` |
| `actions/upload-artifact` | `v4` | `ea165f8d65b6e75b540449e92b4886f43607fa02` | `v4.6.2` |
| `actions/download-artifact` | `v4` | `d3f86a106a0bac45b974a628896c90dbdf5c8093` | `v4.3.0` |
| `docker/setup-buildx-action` | `v3` | `8d2750c68a42422c14e847fe6c8ac0403b4cbd6f` | `v3.12.0` |
| `actions/dependency-review-action` | (new) | `bbc44d14a204704ccc493733616cd1e93a0321ec` | `v5.0.1` |

- `scripts/ci/action-pins.mjs` (run by `workflow-lint`, tests in
  `scripts/ci/action-pins.test.mjs`) fails on an unpinned reference, a missing
  tag comment, one action at two SHAs, one SHA under two tags, or a checkout
  without `persist-credentials: false` as a direct key of its `with:` (the
  text inside a block scalar such as `sparse-checkout: |` does not count).
- It reads `.github/workflows/*.yml` and every `action.yml` under
  `.github/actions/` (there are none today).
- It is a line reader, not a YAML parser. It rejects the `uses` spellings it
  knows it cannot place (flow mappings and sequences; quoted, tagged or
  anchored keys; complex `? uses` keys; double-quoted keys with an escape),
  not every spelling YAML allows. Owner decision 3 is the enforcement that
  does not depend on it.
- It is offline: it does not prove a SHA matches its tag. To check one by hand:
  `git ls-remote --tags https://github.com/<owner>/<repo> 'refs/tags/<tag>*'`
  (for an annotated tag, compare with the `^{}` line).
- `.github/dependabot.yml` opens one grouped `github-actions` pull request a
  week, updating each SHA and its comment together.

## Dependency review (#467)

`.github/workflows/dependency-review.yml` runs
`actions/dependency-review-action` on every pull request and fails on a newly
added or changed dependency with a known vulnerability of severity low or
above. `fail-on-scopes` covers development packages too: the action's default is
runtime only, and on 26 December 2026 it passed `minimist` 1.2.5 (critical) as a
development dependency in the rehearsal #1076, which `npm-audit` refused. It is a separate workflow, not in `ci-gate`'s `needs`, so it is advisory
until the owner requires it. It needs the repository's dependency graph; where
that is off or not licensed, the job fails with the action's own message.
`scripts/ci/action-pins.test.mjs` holds both settings.

## Script lint (#467)

`scripts/ci/script-lint.mjs` runs actionlint with shellcheck and pyflakes on,
over the workflow files changed since the base (`HEAD^1`; the `workflow-lint`
checkout has `fetch-depth: 2`). It fails only on a finding in a step with a
changed line. Findings in untouched steps are counted in the summary and do
not fail: this is the first stage, and linting every script is a later
decision.

- shellcheck is the runner image's; pyflakes is installed hash-locked from
  `scripts/ci/lint-requirements.txt`.
- actionlint skips a linter it cannot find without an error. So the script
  first lints a known-bad workflow and fails unless both linters report on it.
- It also fails when the base commit or actionlint's result cannot be read.
- On 2026-12-13, with shellcheck 0.11.0 and pyflakes 3.4.0 locally, all seven
  workflow files had no finding.

## Uploaded-artifact check (#467)

Each of the six uploads in `ci.yml` is preceded by
`node scripts/ci/artifact-check.mjs <artifact>` and runs only when that step
wrote `safe=true`. The check fails on:

- a missing report (the table in the script names the report per artifact).
  The upload still runs, so a failed job keeps its diagnostics;
- an unexpected file: a symlink, a non-regular file, anything under `.git`, an
  env, credential or key file name. For the two single-pattern artifacts
  (`khronos-validation`, `studio-e2e-results`) the file list is exact. The
  four directory artifacts have no exact list yet; `receiving-blender` keeps
  its own manifest check (`stage_evidence.py verify`);
- a sensitive marker in any file: the canary strings
  (`SYNTHETIC-SECRET-MARKER`, `PRIVATE-CANARY`, `TOKEN-CANARY-PRIVATE`), a
  private key header or a GitHub token shape. Only the marker's name and the
  file are printed. An unexpected file or a marker stops the upload.

Limits: bytes are read as stored, so text inside a zip, USDZ, MVR or a
compressed PDF stream is not seen. The four uploads in the dedicated
workflows are not covered.

`scripts/ci/artifact-check.test.mjs` has the fixtures (an artifact holding the
synthetic marker, missing reports, unexpected files, and clean controls) and
fails if an upload in `ci.yml` loses its check or its condition.

## Slow Ubuntu mirror

`receiving-blender` installs Blender (189 MB, 160 packages) with
`scripts/ci/apt-install.sh`. The runner image lists Azure's Ubuntu mirror first
and `archive.ubuntu.com` second, and `apt` changes mirror on an error but not on
low speed. On 22 December 2026 the install step took 25 to 120 seconds in 27 of
32 runs and 9 to 15 minutes in the other five, once past the job's 15 minutes.

The script gives the first download 180 seconds. After that it removes the Azure
line from the runner's mirror list and continues from the archive, keeping the
packages already downloaded. `apt` still checks every package against Ubuntu's
signed index. The run shows a warning when this happens. A download that fails
twice fails the job.

Browser jobs use `scripts/ci/playwright-install.sh`. Playwright chooses its own
packages (22 MB for Chromium) and downloads and installs them in one command,
which must not be stopped halfway. The script therefore has it download only,
for at most 180 seconds, drops the Azure line if that runs out, and then runs the
usual `playwright install --with-deps`. In 160 CI runs of 22 to 24 December 2026
the old step took 18 seconds at the median, but over 5 minutes in 7 of 556 cases.
The slowest was cancelled after 20 minutes, and its job with it.

## Not yet shown on GitHub Actions

None of this branch has run on GitHub. The first pull request run should
confirm, and until then these stay open:

- #466: the sparse checkouts (`ci-gate`, `receiving-blender-artifact`), the
  receiver artifact download and the container check pass with the pins and
  `persist-credentials: false`. Locally: those jobs differ from `c629d6e`
  only by the pins, that key and the artifact check, and no step after a
  checkout fetches, pushes or reads a token.
- #467: a pull request that adds a known-vulnerable dependency is flagged by
  `dependency-review`. Only a real pull request can show this; the local
  vulnerable-dependency test goes through `npm audit`, a different mechanism.
- `workflow-lint`: the runner's shellcheck is found, the hash-locked pyflakes
  installs on Python 3.13, and the `npm-audit` CLI tests pass on the
  `setup-node` Node 22 (seen locally on node 22.23.5 / npm 10.9.9).
- The artifact check against the real contents of `cad-readback`,
  `receiving-blender` and `publication-readback` (run locally only against
  `export-fixtures` and `khronos-validation` output).

## Observed on #324

| Run | Route | Summed job-minutes | `ci-gate` |
|---|---|---|---|
| Before: PR #320 (one docs file), run 48532455502 | (none) | 44.95 | (none) |
| Full route, run 48542409306 | full | 46.77 (new jobs: `changes` 0.13, `npm-audit` 0.30, `workflow-lint` 0.32, `ci-gate` 0.12) | pass |
| Superseded by a newer push, run 48542270505 | full | 5.43 | fail, every cancelled job listed |

A docs-only commit on #324 itself still routes full. The route is decided on
the pull request's whole diff against its base, which here includes `ci.yml`
and `scripts/ci/`. Run 48546150651 shows this: `route=full`, with each
non-prose path listed. That run also failed one Playwright test:
`review-compare-submit.spec.ts:135`, a `browserContext.close` protocol error,
with 109 other tests in the shard passing. `ci-gate` reported it as a failure.

The prose route is shown on a draft pull request stacked on this branch, whose
only change is a docs Markdown file.


## Where CI time goes (#468)

`node scripts/ci/job-timing.mjs collect Scenographist/scenographist 30 > sample.json`
reads green first-attempt pull request runs through `gh`, and
`node scripts/ci/job-timing.mjs report sample.json` prints the figures. It is
read-only. Sample: 30 distinct heads created on 22 December 2026 between 15:36
and 21:18 UTC, each with a green `ci-gate` and both browser shards run.
Percentiles are nearest-rank, median / p95.

| Quantity | Time |
| --- | ---: |
| Run created to `ci-gate` finished | 116 / 153 min |
| The same jobs if a runner were always free | 29 / 31 min |
| Wait for a runner, shard 1 | 29 / 69 min |
| Wait for a runner, shard 2 | 39 / 69 min |
| Wait for a runner, `changes` (the first job) | 20 / 45 min |
| Browser step, shard 1 | 20 / 22 min |
| Browser step, shard 2 | 27 / 29 min |
| Gap between the two shard starts | 3 / 31 min |
| Summed job time per run | 91 / 100 min |

A shard finished last in 29 of 30 runs. Even so, most of the time is
waiting: the work takes about half an hour and the median run takes about two.
Waits varied with load, not with the change. Heads created between 15:00 and
18:00 UTC mostly waited more than 20 minutes for their first job; those created
after 18:00 waited under two.

**Decision, 2 January 2027: five shards, still 35 minutes each.** Owner approved.
The suite had grown to 1,023 cases and about 126 minutes of tests. In 60 shard jobs
of the days before, every one of the four shards reached 32 to 33 minutes of tests,
and eleven jobs were cancelled at 35 minutes, eight of them with no failed test.
Replayed from the times of those jobs, 19:18:20:20:23 puts the slowest shard at 26
minutes of tests, and at 28 when every test takes as long as in the slowest tenth
of its runs. Set-up adds about two minutes. An even split gives 27 and 30. The cost
is one more runner for each full run, in the same queue. All five shards together
can take about 20 more minutes of tests before this has to be looked at again.

**Weights measured again, 29 December 2026: 24:20:25:31.** Still four shards of 35
minutes. Tests added since 27 December fell mostly into the first shard: on eight
complete runs of 29 December (869 to 890 cases) it had 30 to 33 minutes of tests
and the others 22 to 28. In one of those runs all 248 of its cases passed, and
the job was cancelled at 35 minutes. Replayed from the times of the same eight
runs, the new weights put the slowest shard at 29 minutes at most. All shards
together are about 108 minutes of tests, so weights cannot go much below 28: when
the suite grows further, it needs another shard, a longer limit or faster tests.

**Decision, 27 December 2026: four shards, still 35 minutes each.** Owner
approved. On eight pull requests of 26 December the first two of the three shards
took 27 to 34 minutes and the third 23 to 28, and one shard was cancelled at 35
with no failed test, 241 of its 249 cases passed. Replayed from the test times of
nine complete runs (721 to 724 cases), 28:19:25:28 puts the slowest shard at 23
minutes of tests; an even split gives 28. The cost is one more runner for each
full run and its set-up, in the same queue. Not yet measured: the effect on gate
time.

**Earlier decision, 25 December 2026: three shards, 35 minutes each.** Owner
approved. The reason is the limit, not the time a pull request waits. By then
both shards took 31 to 34 minutes, evenly split, and several runs were cancelled
at 35 with no failed test. Replayed from measured times, 34:34:32 puts the
slowest shard at 21 minutes of tests, with 478 cases and with 538. The cost is
one more runner for each full run and its three minutes of set-up; on a busy day
that job waits in the same queue. Not yet measured: the effect on gate time.

The figures above and the reasoning below are from the two-shard runs.

**Earlier decision: keep two shards and the 35-minute limit.** With the browser work
split evenly and no extra wait, a third shard would save at most 10 / 12 min.
It also adds a job to the same queue, so on a busy day it could make the gate
slower. Starting shards earlier does not help while the first job waits too.
Test a third shard only when waits are short, against the rule in #468: median
and p95 gate time both improve, with no new skips. What would help now is fewer
runs competing for runners, or a higher runner limit, which is an owner and
cost decision.

Limits: one busy afternoon, no failed, cancelled or re-run heads, and no hosted
trial of a shared build or a third shard. The job API does not say why a job
waited.

Run IDs:

```text
51172438330 51155180502 51155151341 51151054637 51151049122 51151036004
51150988071 51143794928 51138358188 51124409803 51121122239 51120612065
51118452770 51115214835 51111075995 51108437750 51108434219 51108429030
51108423999 51105395632 51104305277 51104245193 51104238813 51104235018
51103083517 51099941413 51099392704 51098647285 51098266407 51097798042
```

## Local browser compatibility and visual checks (#476, #477)

`npx playwright install chromium firefox webkit` installs the three engines
matched to the lockfile. Run `npx playwright test -c playwright.portable.config.ts`
to exercise four shared cases per engine against the disposable local Worker.
The portable project allowlist covers Brief draft recovery, the first saved
Experience zone, live review expiry, and keyboard comment reopen. Playwright's
WebKit is a desktop test engine. Physical Safari and device input are tracked
in #147.

`.github/workflows/portable-browsers.yml` runs the same four cases in Firefox
and WebKit every night at 03:17 UTC, and on pull requests that change the
workflow, the portable config or one of the four specs. It is advisory: it is
not a required check and not part of `ci-gate`. A red run lists every failing
journey, and each failure needs an issue. It is limited to those pull requests
because runner waiting time already dominates CI (#468). To remove it, delete
the workflow and `scripts/ci/portable-browsers.test.mjs`.

`npx playwright test -c playwright.advisory.config.ts` runs the four macOS
arm64 Chromium snapshots and samples the 500-object scene. To exercise the
snapshot negative controls, set `SCENOGRAPHIST_VISUAL_SHIFT=1` and select
`--project=visual-macos-arm64`. A one-CSS-pixel shift must fail each snapshot.

**To record both runs** (#477), on a Mac with Apple silicon, in a fresh clone
at the commit to verify, after `npm ci` and
`npx playwright install chromium`:

```bash
node scripts/ci/visual-qualification.mjs --out ../visual-receipt.json
```

Add `--budget` on the reference Mac below. The receipt names the commit, the
machine, the baselines' hashes and every result. It says `verified` only when all
views match and each one then fails by its pixels. A page that did not open is
not a failed control. On any other machine, or with local changes, the command
refuses and writes nothing. A run that crashes, or has an error outside its
tests, is not verified either. Each view must have run in the Chromium version
that the installed Playwright expects, in its default browser folder.

**What the receipt does not show.** It is plain, unsigned JSON that anyone can
edit, so it records a run and does not prove one. For a hosted run, compare it
with the artifact on the run's own page. The command does not look at files Git
ignores, such as `.env.local`, or compare installed packages with the lockfile.
That is why it asks for a fresh clone and `npm ci`.

The owner can also start `.github/workflows/visual-macos.yml` by hand. GitHub's
runner is a virtual Mac, and the receipt's `virtual` field should say so. Its text or graphics
may differ from the Mac that made the baselines; if so, the result is
`not-verified`, and the baselines are not to be replaced to make it pass.

Set `SCENOGRAPHIST_ADVISORY_BUDGET=1` and select `--project=scene-measurement`
to enforce the fixture budget on the reference workstation used to size it
(Mac15,7 with 18 GiB RAM, macOS 26.5.2 arm64, headless Chromium 159.0.8154.6).
The limits are 1.4 MB cold and 35 kB warm network transfer, 67 ms frame p95
and 150 MB sampled renderer JavaScript heap in either phase. The same run
injects a delay that must exceed the fixed frame limit. The receipt includes
the observed values, budget, browser version and fixture ID digest. The
transfer comes from Resource Timing and excludes WebSocket frames. The CDP
heap observation covers JavaScript, and the limits are advisory for this
fixture and reference workstation.

## Device packet software lane (#478)

The default Playwright config excludes only `device-packet.spec.ts`; the
separate `playwright.device.config.ts` includes exactly that packet. The
inventory-only config ignores neither lane. `npm run check:device:lanes`
reuses the existing discovery/partition validator to prove every case belongs
to exactly one lane with unchanged listed settings. At the current main this
is341 total=335 regular+6 packet, zero omissions/duplicates/settings changes.
The regular shard/reconciliation machinery remains unchanged.

`npm run test:device:software -- --trace off` enables the original packet
explicitly. CI runs it as `device-software` with a50-minute job bound because
its original cases allow40minutes. All existing job ceilings remain35minutes.
All original case timeouts, warning/error assertions and cold/warm repeat
counts remain. CI rejects environment filtering/repeat overrides. Its single-slot
plan is reconciled by the existing strict diagnostics: empty/all-skipped,
partial, duplicate, interrupted and missing reports cannot be green.
`ci-gate` explicitly requires this job on full runs and fails if it is missing,
failed or cancelled. Prose-only intentional skip rules remain unchanged.

The packet is **software/emulation validation**, not physical-device or
listening evidence. No raw packet/fixture file is uploaded: local files can
contain disposable fixture credentials. The ordinary public shard summaries
retain their existing safe allow-list. Owner retains branch-rule settings and
release decisions.

Activating the full packet exposed a sample-quality failure on the1million-
triangle emulated-phone case: five seconds yielded16–19 frames, and the existing
validator correctly warned that p95 was the slowest frame. The warning/assertion
is preserved. Software requests24 actual frames with a60-second upper sampling
bound; dragging continues until sampling ends, and actual elapsed milliseconds
are recorded. The original repeat counts/per-test timeouts are unchanged and an
additional24-frame assertion is made. Default physical fixed-window collection
is unchanged. Exhausting the bound never invents samples or suppresses warnings.

`npm run check:device:release -- /private/path/claim.json` is a separate
fail-closed component evidence preflight. It consumes the existing final device
validator and Q1 sound receiver policy, requiring the matching real build/device
or physical A/V record plus a matching listening observation. Missing, stale,
incomplete, emulated and known software/fixture records refuse. Output is fixed
reason codes only, never private notes, device IDs, paths, links or credentials.
Even an eligible record says `releaseAuthorized:false` and
`listeningPassInferred:false`: authenticity, listening judgment and release are
owner decisions. A software-packet success cannot substitute for that record.
No actual physical-record success was observed in this session.

## Merged, but not on `main`

GitHub calls a pull request merged when it goes into any branch. If its base
branch has already landed, the change stays there. `stacked-merges.mjs` finds
these. It only reads:

```bash
git fetch origin
node scripts/ci/stacked-merges.mjs collect Scenographist/scenographist > pulls.json
node scripts/ci/stacked-merges.mjs report pulls.json
```

It needs a full clone and refuses a shallow one. It compares content, not only
history, so a squash, a cherry-pick or a change that arrived in pieces is not
reported. Exit 0: nothing is lost. 1: something needs a person. 2: refused.
Without the fetch, a change that only an open pull request carries looks
`missing`; the report names every open pull request it could not read.

| State | The change |
| --- | --- |
| `reached`, `same-patch`, `present` | got to `main`. If the report says none of its lines is there today, it was reverted or replaced since |
| `arrived` | matches `main` line by line, which common lines can do by chance, so the report lists it |
| `open` | is carried by the open pull requests it names, as the same commits or as the same changed lines |
| `partial`, `missing` | some or all of its lines never reached `main` |
| `unavailable` | could not be checked |

`partial` is a question, not a verdict: a change rewritten on its way to `main`
looks the same as one half lost, and a replacement in other words looks `missing`.
A line counts as arrived if `main` added or removed it in that file in a commit the
pull request did not start from, so a common line can still be counted by chance.

The report also names files of a landed change that hold none of its lines today
(moved, rewritten or taken out since; this does not change the exit code), and an open recovery that targets another branch,
which can be lost the same way.

**What a person decided** about each loss is in
`scripts/ci/stacked-merges.decisions.json`: `recovery-open`, `recovered`,
`superseded` or `not-needed`, the pull requests it relies on, and why. The report
looks up where each of those is now (`landed`, `open`, `open-elsewhere`,
`merged-elsewhere`, `gone`, `closed`). A loss counts as settled only while the
branch being checked holds all of them. `gone` means a recovery landed and nothing
of it is there now; `unknown`, that its change cannot be delimited in this clone. Add an entry when the report lists a new one. `--json` prints
everything for other tools.

### Result at `2c1fb053` (26 December 2026)

732 merged, 85 of them into another branch: 40 `reached`, 8 `same-patch`,
3 `arrived`, 21 `open` and 13 `partial`.

- **Five wait for a recovery:** #749 (#1022), #750 (#1012), #754 (#1017),
  #756 (#1009) and #1019 (#1042, which targets
  `s04/838-server-generation-gate`, not `main`).
- **#192** is back, through #1024 and #1034.
- **#757** was replaced by #870 in other code. Two gaps are left; the decisions file names them.
- **Nine more** are recovered or differ in a few lines.
- The other `open` ones are stacks that have not landed yet. #973 alone carries 12.

To avoid it, change a stacked pull request's base to `main` once its base branch
has landed, before merging it.
