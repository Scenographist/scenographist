# Specialist roles, measured routing and independent review (SCENO-INT-30, #610)

`scripts/intelligence/specialists.mjs` decides which specialist role may work on a task, or abstains, and later decides whether that role's patch has been independently reviewed. Inputs and outputs are records with digests.

It is offline only. It runs no model or agent, and makes no network call. It reads no secret, and pushes, comments, merges and deploys nothing. Production CI is unchanged: this PR edits no workflow, and no role may patch one.

**Status: draft.**
- Evaluation results come from SCENO-INT-29 (#609), which is unclaimed and unbuilt. `fixtures/specialists/evaluations.json` stands in. **Routing on the fixture proves the rules, not any model's skill.**
- Record shapes are provisional until the shared schemas in SCENO-INT-03 (#583) land. Until then, `validateRoles`, `validateEvaluations`, `validateTask` and `validateReview` are the closed checks: unknown fields are refused.
- Tool and action names will be reconciled with the identities in the SCENO-INT-02 (#582) authority matrix once it is published.

## Roles (`sceno.intelligence.specialist-roles/v1`)
There is one role per domain: geometry, CAD, rendering, GPU, physics, audio, interop, frontend and security. Each role declares:

| Field | Meaning |
| --- | --- |
| `id`, `version` | A role whose version changes needs fresh evaluations; older results read as `stale-evaluation`. |
| `owns` | Repository path globs (`**` crosses directories, `*` does not). Paths with `..`, an absolute root or a backslash are refused. |
| `tools` | Only these: `read_repo`, `search_repo`, `read_receipt`, `run_tests` and `propose_patch`. Every tool has `maxSeconds` (1–3600). `run_tests` takes an exact command allowlist with no shell metacharacters. `propose_patch` takes `paths` (a subset of `owns`) and `maxFiles`. |
| `reviews` | Roles that review this role's work. A role never lists itself. |
| `mustReview` | Globs this role must review whoever authored the change. Security covers `.github/**`, `worker/auth/**`, `worker/middleware/**`, `migrations/**`, `wrangler.toml` and the package manifests. |

No role can hold `merge`, `deploy`, `spend`, `provision`, `read_secret`, `network`, `train`, `acquire_model`, `push`, `open_pr`, `post_comment`, `close_issue`, `approve_pr` or `edit_ci_gate`. A task asking for any of them abstains. External actions belong to people, through SCENO-INT-31's permission broker (#611).

The fixture's ownership map is a proposal over today's paths, for owner review. It is not a decision about code ownership. Security owns CI workflows **for review only**: its `propose_patch` excludes them.

## Routing (`sceno.intelligence.route-decision/v1`)
`route(task, roles, evaluations, policy)` applies these steps in order:
1. **Validation:** invalid input abstains (`invalid-input`).
2. **Actions:** a forbidden action gives `forbidden-action`; an action outside the catalogue gives `unknown-action`.
3. **Ownership:** a path that no role owns gives `unowned-path`.
4. **Candidates:** roles owning every path and holding every action within its bounds.
   - Owners whose patch bounds exclude a path, or that exceed `maxFiles`, give `outside-tool-bounds`.
   - No single owner gives `needs-decomposition` (SCENO-INT-31 splits such tasks).
5. **Measurement:** for each candidate, the best evaluation that meets all of these:
   - it is for this exact role version;
   - its contamination is `clean`;
   - its scorer is not the role itself;
   - it has at least `minTrials` trials.

   The score is the Wilson 95% lower bound of passes/trials and must reach `minLowerBound`. The failure reasons are `unmeasured`, `stale-evaluation`, `contaminated`, `self-scored`, `too-few-trials` and `below-threshold`.
6. **Ties:** if the top two qualifying roles are within `tieMargin`, the result is `ambiguous`.
7. **Reviewers:** the routed role's first listed reviewer, plus every role whose `mustReview` covers a touched path. No reviewer gives `no-independent-reviewer`.

Default policy: `minTrials` 20, `minLowerBound` 0.70, `tieMargin` 0.02, `z` 1.96. Each decision records:
- the policy;
- the task, roles and evaluations digests (SHA-256 of canonical JSON);
- the evidence: suite ID and digest, starting SHA, scorer, trials, passes and lower bound;
- the required reviewers.

Abstention is a normal outcome. It hands the task to a person, with the reasons.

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
node --test scripts/intelligence/specialists.test.mjs
```

The command runs 12 tests. #641 and #642 each add a `node --test scripts/intelligence/*.test.mjs` step to the existing CI job, which would pick this file up. This PR does not edit CI itself.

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

Exit codes: 0 routed or valid; 1 invalid roles; 3 abstained; 2 unreadable input.

## Limitations
- **Fixture evaluations only:** no measured skill exists until #609 produces sealed results.
- **Proposed ownership:** the path map is a proposal; overlapping owners are allowed and are settled by measurement or abstention.
- **Whole-task scoring:** routing scores a role on a whole suite, not per task type. Finer measurement would need #609 to report per category.
- **Not authentication:** identities in reviews are labels. Binding them to real credentials is SCENO-INT-02 and SCENO-INT-19 (#582, #599).
- **Glob support:** only `*` and `**`.

## Failure handling and rollback
- Any invalid or untrusted input abstains; nothing is routed by default.
- Rollback: revert the PR. It adds files under `scripts/intelligence/` and `docs/intelligence/` only, and nothing else imports them.
