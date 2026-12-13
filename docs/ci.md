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
  - `scripts/ci/npm-audit.test.mjs` covers the three outcomes, including the
    real CLI against a synthetic registry on 127.0.0.1 (503 outage, one
    synthetic vulnerable dependency, and the same dependency with no advisory).
- `workflow-lint`:
  - runs `node --test scripts/ci/*.test.mjs`;
  - runs `node scripts/ci/action-pins.mjs` (see Action pins below);
  - runs actionlint 1.7.12 over every workflow. The module comes through the
    Go proxy and is verified against the Go checksum database.
  - shellcheck and pyflakes are off: this job checks syntax and expressions
    only. Turning them on would report on the dedicated workflows' scripts,
    which have their own owners.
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
  tag comment, one action at two SHAs, one SHA under two tags, a checkout
  without `persist-credentials: false`, or a `uses:` form it cannot read. It is
  offline: it does not prove a SHA matches its tag. To check one by hand:
  `git ls-remote --tags https://github.com/<owner>/<repo> 'refs/tags/<tag>*'`
  (for an annotated tag, compare with the `^{}` line).
- `.github/dependabot.yml` opens one grouped `github-actions` pull request a
  week, updating each SHA and its comment together.

## Dependency review (#467)

`.github/workflows/dependency-review.yml` runs
`actions/dependency-review-action` on every pull request and fails on a newly
added or changed dependency with a known vulnerability of severity low or
above. It is a separate workflow, not in `ci-gate`'s `needs`, so it is advisory
until the owner requires it. It needs the repository's dependency graph; where
that is off or not licensed, the job fails with the action's own message. It
has not run on GitHub yet.

Not done from #467: shell and Python lint for changed workflow scripts, and the
uploaded-artifact check (missing report, unexpected files, synthetic markers).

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
