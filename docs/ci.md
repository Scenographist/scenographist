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

The existing check names are unchanged. A skipped routed job still reports its
own check, as "skipped". `studio-e2e` still passes only when both shards pass,
or when both were skipped on the prose route.

## Browser shards: one count, verified reports, reconciled results

- **One shard count** (#484). The `shard` matrix of `studio-e2e-shard` is the
  only place the count is written. Discovery, the `--shard` denominator and
  the summary label read `strategy.job-total`. `PWTEST_SHARD_WEIGHTS` must
  hold one weight per slot.
  - `scripts/ci/shards.test.mjs` (in `workflow-lint`, every pull request)
    checks the current `ci.yml` and fails altered copies: a matrix slot
    removed, the denominator changed to 3, a literal discovery count, a wrong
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
- **The two shards are reconciled** (#483). Each shard's
  `public-summary.json` carries a record: commit, run, attempt, slot, the
  digest of the complete assignment, and the ids it planned and completed
  (Playwright id hashes; no titles). `studio-e2e` downloads both and runs
  `scripts/ci/e2e-reconcile.mjs`, which passes only when:
  - there is one record per matrix slot;
  - every record is for this commit and run, and verified by its own shard;
  - every digest is the same, and the planned ids reproduce it;
  - every planned case was completed exactly once. A duplicated or missing
    case is named by id.

  A partial re-run passes with the earlier shard's verified record from the
  same run. A record that is unverified, from a later attempt or from another
  run fails; re-run both shards. The documentation-only skip is unchanged.
  Observed locally on 13 December 2026 (not in GitHub Actions): the full
  suite listed 312 cases, planned 126 and 186, and ran as two shards in 15.0
  and 19.4 minutes: 117 and 181 passed, 9 and 5 skipped, all approved. Both
  reports verified against the plan and reconciled, also with one shard's
  record marked as a later attempt.
  Not yet observed in GitHub Actions: a run of these jobs, and whether
  `download-artifact` returns the earlier attempt's artifact on a partial
  re-run. If it does not, the step fails with `missing-slot` and both shards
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
  - runs `node --test scripts/ci/*.test.mjs`;
  - runs `bash scripts/ci/draw-specs.sh` on every pull request. A spec that
    opens `/draw` but is not selected, and so is missing from the paths of
    `draw-input.yml`, fails here;
  - runs actionlint 1.7.12 over every workflow. The module comes through the
    Go proxy and is verified against the Go checksum database.
  - shellcheck and pyflakes are off: this job checks syntax and expressions
    only. Turning them on would report on the dedicated workflows' scripts,
    which have their own owners.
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
    - A shared file is counted once per row. Images, fonts and wasm count in
      "all client files" only.
  - A row is flagged only when it grew by more than both 8 KiB and 2%.
  - It never fails the gate: the script exits 0 on every path, the step has
    `continue-on-error: true` and a 3-minute bound, and the script stops
    building after 2 minutes. `continue-on-error` does not cover the job's own
    15-minute bound: with the slowest sampled `validate` run (7.37 min) the
    step leaves at least 4.6 min. Rollback: remove the step.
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
  | `validate` | 7.37 min | 15 |
  | `sam3d-cpu` | 0.32 min | 5 |
  | `sam3d-container-check` | 0.45 min | 5 |

  Other jobs keep their existing bounds.
- Unchanged:
  - local-only Wrangler dry runs;
  - the restore drill in `deployment-preflight`;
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
  alone and inside the full Worker suite (eleven runs). The slowest run used
  about 2.1 s of the default 5 s limit, so the case keeps the default; if CI's printed phases
  show a healthy runner near it, set a limit from those numbers.
  Vitest hides console output of passing tests when it detects an AI agent
  environment; CI and a plain terminal show the line.

## Owner decisions

1. **Require `ci-gate`.** First let it report on a pull request. Then the owner
   can add a branch rule or ruleset on `main` requiring the `ci-gate` check. As
   of `dbc3604`, `main` is unprotected, with no required checks or rulesets.
2. **Main push supersession.** The concurrency group `ci-${{ github.ref }}`
   with `cancel-in-progress: true` cancelled 10 of the latest 12 main pushes
   (2026-12-10). Every merge still reached a tested tip.
   - Per-commit main coverage needs a per-SHA group for pushes, for example
     `ci-${{ github.event_name == 'push' && github.sha || github.ref }}`.
   - Cost: about 41–45 job-minutes per extra main push.
   - Not changed here.
3. **Action pins** (follow-up, after the open CI-adjacent PRs settle). Today
   every workflow uses mutable major tags:
   - `actions/checkout@v4`, `actions/setup-node@v4`, `actions/setup-python@v5`,
     `actions/upload-artifact@v4`, `docker/setup-buildx-action@v3`.

   The plan is one coordinated change across all workflows:
   - pin each action to a full commit SHA with the tag in a comment;
   - add `.github/dependabot.yml` with the `github-actions` ecosystem, and
     `npm` if wanted, so pins stay maintained.

   Today the repository has the managed (dynamic) "Dependabot Updates",
   "Dependency Graph" and "CodeQL" workflows, and no `dependabot.yml`. Their
   settings were not readable with this session's token; the owner can confirm
   them in Settings → Code security.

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
