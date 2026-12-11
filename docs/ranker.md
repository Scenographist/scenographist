# First specialist: ranking editable operations (#394 M3)

The ranker orders candidate edits for a recipe. Each candidate is a list of native `SceneOp`s. The ranker never invents geometry, and every candidate is validated natively before preview.

- **Code:** `shared/ranker/spec.ts` (task, features, recipe, thresholds, comparison, review, release gate) and `shared/ranker/proposal.ts` (artifact checks, validation, diff, undo, fallback).
- **Tests:** `worker/test/ranker.test.ts`.
- **Status:** nothing is trained or called, and no release is decided here.

| Item | Where | What holds today |
| --- | --- | --- |
| Target | `RANKER_TASK = rank-editable-operations/1` | The vocabulary is `scene-ops/2026-12-11`. Supported ops are `move`, `resize`, `rotate`, `set material`, `set notes` and `reparent`. |
| Candidate IDs | `candidateId` | `cand-` plus the first 16 hex characters of SHA-256 over the canonical ops. |
| Tie-break | `rankOrder` | Score descending, then fewer hard failures, then ID. |
| Features | `features` | Validity, violations, constraint failures, the change in failures, op count, distance moved, and unsupported ops. The input type has no reviews, and a test shows that flipping review judgments changes nothing. |
| Acoustics | `ACOUSTIC_OPERATIONS` | Descriptors map only to `set material`. Anything else (for example a level or source) is reported as unsupported; that needs S10 or T1. |
| Timing | `timingProblems` | Integer ticks in [0, duration) with stable cue IDs, as in S09's T1 (#397). This is a local check until `shared/playback` merges. |
| Training recipe | `evals/ranker/recipe.v1.json` | `specified-not-run`. An owned pairwise logistic ranker over the features above (8 parameters, no base model). `manifestDigest: null` until a real corpus is pinned. |
| Thresholds | `evals/ranker/thresholds.v1.json` | Recorded 2026-12-11, before any training. The recipe pins their version and SHA-256. |
| Comparison | `compareToBaselines` | Blocked unless the candidate, the rules baseline and the Workers AI baseline are all scored with non-synthetic evidence and a measured cost. After that, every threshold must hold against both baselines. |
| Blind review | `blindPackets` | Letters are shuffled per brief by a seeded hash, and object IDs and names are renumbered. The key comes back separately, and the packet is marked synthetic. |
| Release | `releaseGate` | Never releases. The best result is `ready-for-owner-decision`, and only with ≥30 non-synthetic professional reviews at ≥60% accept plus a comparison that meets the thresholds. |
| Artifact | `artifactProblems` | The manifest's code revision, data manifest digest, weights SHA-256 and vocabulary must match. A vocabulary mismatch is reported first. |
| Before preview | `checkCandidate`, `previewable` | Checks the base revision, missing objects and parents, and dimensions in (0, 10000] m. Then `applyOps` and `validateScene` cover bounds, cycles and locks. |
| Diff, cancel, undo | `proposalDiff`, `decide`, `inverseOps` | The diff is read-only. Cancel returns the same scene. Accept advances one revision and returns the exact inverse ops. |
| Fallback | `chooseRanker` | Uses the newest accepted version whose artifact still matches; otherwise manual mode. |

**Open:**

- No corpus beyond the three seeds.
- No recorded Workers AI baseline (#400 and #412).
- No training run, no reviewers.
- G2 (#379) and T1 (#397) are not merged.
