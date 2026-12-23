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
| Normalization | `normalizeOps`, `rank` | Each op is parsed, and an op identical to the last one on the same object is dropped. Inputs that normalize to the same ops are one candidate with one ID, and `duplicates` counts the inputs folded into it. |
| Conflicts | `opConflicts`, `checkCandidate` | Flagged before anything is applied: the same property given two values, an object added twice, or an op on an object the candidate removed. These are `invalid-operation`. |
| Target identity | `targetsOf`, `targetFingerprint` | A candidate can pin the objects it targets. If a pinned object was replaced or changed, the candidate is stale even at the same revision. The fingerprint is FNV-1a and is not cryptographic. |
| Preview gate | `previewPlan` | A candidate using an unsupported op (such as `remove` or `set locked`) goes to `manual` and is never previewed. A candidate that fails native validation or any hard constraint goes to `refused`, however well it scored. |
| Source | `CandidateSource` | `rules`, `ranker`, `geometry` or `designer`, with a reference. It is kept through ranking, the preview gate and correction. |
| Review flags | `reviewFlags` | A candidate needs review if it touches an unmeasured dimension, or a `min-clearance` whose required gap is unknown. |
| Approval | `acceptProposal` | Nothing is accepted without a completed assessment that covers every review flag. Otherwise the scene is returned unchanged. |
| Correction | `correctCandidate` | A designer's correction becomes a new candidate. Its source is `designer` with `correctedFrom`, and it records how many ops changed. The original is untouched. |

Dec 12 tests:

- **`worker/test/ranker-acceptance.test.ts`** covers items 52–66.
- **`worker/test/ranker-continuity.test.ts`** covers items 67–69:
  - It applies a ranked, previewed and assessed edit through `POST /api/scenes/:id/ops`.
  - A retried lost acknowledgement gets 409 and is not applied twice.
  - It undoes the edit through the same route, and unrelated objects stay identical.
  - A take frozen before the edit excludes it.

On the second baseline: #150 and the #372 draft (Dec 12) withdraw hosted inference, so the pinned Workers AI baseline cannot be recorded. `compareToBaselines` therefore stays `blocked`. Choosing a replacement second baseline, such as the TS geometry baseline used in #438, is the owner's decision.

**Open:**

- No corpus beyond the three seeds.
- No second baseline. The Workers AI one is withdrawn, and its replacement is decision D6 in #439.
- No training run, no reviewers.
- Not connected to the intent-scoring benchmark in `docs/intent-scoring.md`, which came later and has its own candidate format.
