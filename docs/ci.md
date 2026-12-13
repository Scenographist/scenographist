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
- `workflow-lint`:
  - runs `node --test scripts/ci/*.test.mjs`;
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
