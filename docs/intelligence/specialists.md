# Specialist roles, measured routing and independent review (SCENO-INT-30, #610)

`scripts/intelligence/specialists.mjs` decides which specialist role may work on a task, or abstains, and later decides whether that role's patch has been independently reviewed. Inputs and outputs are records with digests.

It is offline only. It runs no model or agent, and makes no network call. It reads no secret, and pushes, comments, merges and deploys nothing. No role may patch a CI workflow.

**Status: rules only; no role or model is qualified.**
- `scorecards.mjs` turns #609's sealed scores into the evaluation records routing reads. No real model has been run through it. `fixtures/specialists/evaluations.json` is made up, so **routing on it proves the rules, not any model's skill.**
- The record shapes here are not among the shared schemas of SCENO-INT-03 (#583). `validateRoles`, `validateEvaluations`, `validatePolicy`, `validateTask` and `validateReview` are the closed checks: unknown fields are refused.
- Evaluations and tasks are at `v2`, which added the task class, interventions and full provenance. A `v1` record is refused, not upgraded, because it cannot say what class it measured. Route decisions are at `v3`, which adds the measured model and runtime.

## Roles (`sceno.intelligence.specialist-roles/v1`)
There is one role per domain: geometry, CAD, rendering, GPU, physics, audio, interop, frontend and security. Each role declares:

| Field | Meaning |
| --- | --- |
| `id`, `version` | A role whose version changes needs fresh evaluations; older results read as `stale-evaluation`. |
| `owns` | Repository path globs (`**` crosses directories, `*` does not). Paths with `..`, an absolute root or a backslash are refused. |
| `tools` | Only these: `read_repo`, `search_repo`, `read_receipt`, `run_tests`, `propose_patch` and `calculate`. Every tool has `maxSeconds` (1–3600). `run_tests` takes an exact command allowlist with no shell metacharacters. `propose_patch` takes `paths` (a subset of `owns`) and `maxFiles`. `calculate` takes `functions`, names from `calculators.mjs`. |
| `reviews` | Roles that review this role's work. A role never lists itself. |
| `mustReview` | Globs this role must review whoever authored the change. Security covers `.github/**`, `worker/auth/**`, `worker/middleware/**`, `migrations/**`, `wrangler.toml` and the package manifests. |

No role can hold `merge`, `deploy`, `spend`, `provision`, `read_secret`, `network`, `train`, `acquire_model`, `push`, `open_pr`, `post_comment`, `close_issue`, `approve_pr` or `edit_ci_gate`. A task asking for any of them abstains. External actions belong to people, through SCENO-INT-31's permission broker (#611).

The fixture's ownership map is a proposal over today's paths, for owner review. It is not a decision about code ownership. Security owns CI workflows **for review only**: its `propose_patch` excludes them.

## Routing (`sceno.intelligence.route-decision/v3`)
`route(task, roles, evaluations, policy)` applies these steps in order:
1. **Validation:** invalid input abstains (`invalid-input`).
2. **Actions:** a forbidden action gives `forbidden-action`; an action outside the catalogue gives `unknown-action`.
3. **Ownership:** a path that no role owns gives `unowned-path`.
4. **Candidates:** roles owning every path and holding every action within its bounds.
   - Owners whose patch bounds exclude a path, or that exceed `maxFiles`, give `outside-tool-bounds`.
   - No single owner gives `needs-decomposition` (SCENO-INT-31 splits such tasks).
5. **Measurement:** each candidate is measured in the task's `taskClass`. If the security role must review any touched path, it is measured in `security` as well, whatever class the task claims. Usable evaluations are those that:
   - are for this exact role version and class;
   - are `clean` of contamination;
   - were scored by neither the role nor the runner;
   - have at least `minTrials` trials.

   They must all be of **one model and one runtime**, across classes and candidates too, or the result is `mixed-models`: what one model did says nothing about another. Give `route` the evaluations of the model that will run. The session then refuses any other model or runtime.

   **Every** usable evaluation must clear every bar, and the worst one is cited, so repeating a run until one passes does not help. The bars are the class pass rate below, a Wilson 95% lower bound of at least `minLowerBound`, and `maxInterventionRate` once it is set.

   The failure reasons are `unmeasured`, `stale-evaluation`, `unmeasured-class`, `contaminated`, `self-scored`, `too-few-trials`, `mixed-models`, `budget-mismatch`, `below-threshold`, `below-class-bar` and `too-many-interventions`.
6. **Budgets:** candidates measured under different budgets are not comparable, including any that fell short: `budget-mismatch`.
7. **Ties:** if the top two qualifying roles are within `tieMargin`, the result is `ambiguous`.
8. **Reviewers:** the routed role's first listed reviewer, plus every role whose `mustReview` covers a touched path. No reviewer gives `no-independent-reviewer`.

The class bars are the L3 rates in the implementation proposal, section 10:

| `taskClass` | Observed pass rate |
| --- | --- |
| `routine` | 90% |
| `isolated-feature`, `ci`, `numerical` | 85% |
| `cross-file` | 80% |
| `security`, `provenance` | 100% |

The Wilson floor is this module's own addition. At small sizes it is the stricter of the two: 40/50 meets the 80% cross-file rate, but its lower bound is 0.67.

Default policy: `minTrials` 20, `minLowerBound` 0.70, `tieMargin` 0.02, `z` 1.96, the class bars above, and `maxInterventionRate` `null`. **The intervention limit is the owner's to choose.** Until it is set, routing records interventions without judging them. An incomplete policy abstains; a missing bar never reads as no bar.

Each decision records:
- the policy;
- the task, roles and evaluations digests (SHA-256 of canonical JSON);
- the evidence, one entry per class: suite, plan and run digests, starting SHA, scorer, budget, trials, passes, interventions and lower bound;
- the required reviewers.

Abstention is a normal outcome. It hands the task to a person, with the reasons.

## From sealed runs to scorecards (`scorecards.mjs`)
`evaluationsFromSealed` scores one #609 run itself, using the hidden oracle, so a hand-written score is never an input. It returns one evaluation per task class. It needs two more documents:
- **`role-suite/v1`:** the role version the run measured and the class of every task in the suite.
- **`interventions/v1`:** how many times a person stepped in on every task, bound to the run's digest and recorded by someone other than the runner. The rate is the share of tasks needing any help.

Both must cover every task; a gap is refused. Missing and over-budget tasks count as not passed. A leak, a canary, a stray result, or an answer too short to search for leaks makes the record `suspected`, which routing will not use.

`scorecard` (`specialist-scorecard/v1`) checks every role against all seven classes and reports `l3ThresholdsMet` with the reasons. Besides routing's bars, it needs:
- the owner's intervention limit (`intervention-limit-unset`);
- an approved model generation in the plan (`model-not-admitted`);
- one budget per class across all roles (`budget-mismatch`).

It never says a role is qualified. `notAssessed` lists what else L3 needs: L2 qualification, a commercial baseline, bounded authority in operation, and independent approval.

## Independent review (`sceno.intelligence.review/v1`, check `review-check/v1`)
`checkReviews(decision, patchText, reviews)` accepts only when every required reviewer approved:
- **this exact patch:** the SHA-256 of the patch text, so a patch edited after review needs a new review;
- **on this base SHA;**
- **for this task;**
- with neither the reviewer's role nor its identity equal to the author's.

A rejection is never outvoted, and an abstained task can never be accepted.

## Evidence
Run with:

```bash
node --test scripts/intelligence/specialists.test.mjs scripts/intelligence/scorecards.test.mjs
```

CI runs both files in its `scripts/intelligence/*.test.mjs` step. Every run in them is synthetic.

The Wilson bounds in the tests were computed independently in Python:

| Passes / trials | Lower bound |
| --- | --- |
| 46/50 | 0.811615 |
| 45/50 | 0.786395 |
| 30/50 | 0.461812 |
| 17/18 | 0.742422 |

The CLI:
- `node scripts/intelligence/specialists.mjs validate-roles --roles <file>`
- `node scripts/intelligence/specialists.mjs route --task <file> --roles <file> --evaluations <file>`
- `node scripts/intelligence/scorecards.mjs record --suite --oracle --plan --run --scorer <id> --binding --interventions [--corpus]`
- `node scripts/intelligence/scorecards.mjs card --roles <file> --evaluations <file>`

Exit codes for `specialists.mjs`: 0 routed or valid; 1 invalid roles; 3 abstained; 2 unreadable input. For `scorecards.mjs`: 0 recorded, or every role meets the thresholds; 1 refused, or some role does not; 2 unusable input.

## Limitations
- **No measured skill:** no real model has been evaluated through this path.
- **Declared classes:** the planner sets a task's class and the binding's author sets each evaluation task's class. Only security is also derived from paths. Reviewers should check that both labels are honest.
- **Reported interventions:** the count is what its recorder wrote; nothing observes the run.
- **Proposed ownership:** the path map is a proposal; overlapping owners are allowed and are settled by measurement or abstention.
- **Not authentication:** identities in reviews are labels. Binding them to real credentials is SCENO-INT-02 and SCENO-INT-19 (#582, #599).
- **Glob support:** only `*` and `**`.

## Failure handling and rollback
- Any invalid or untrusted input abstains; nothing is routed by default.
- Rollback: revert the PR that made the change. Only `team.mjs` imports these modules, and no production code does. Reverting the v2 records also means reverting their fixtures.
