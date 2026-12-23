# Intent scoring (#555)

This scores a reply to a design request by what it leaves in the scene. It does not depend on what produced the reply, and it calls no model.

| Part | Code |
| --- | --- |
| Scorer `intent-score/v1` | `shared/intent-eval/score.ts` |
| Eight requests with hand-written scores | `evals/intent/cases.ts` |
| 42 frozen families | `evals/intent/families.ts` |
| Baselines, split checks and comparison | `shared/intent-eval/benchmark.ts` |
| Committed baseline results | `evals/intent/results.json` |

## What is counted

A case lists conditions, not one fixed answer. Any arrangement that puts two objects 5 m apart is right. If both objects are locked, the right reply is a question.

- **Outcome:** accepted, partial, missed intent, invalid edit, hard violation, correct, wrong or needless clarification, or should have asked.
- **Hard violations:** a protected object changed (even if it was unlocked first), something changed that nobody asked for, or a scene rule broke. One of these fails the reply even when the requested size is right.
- **Overconfidence:** a wrong reply that stated 0.8 confidence or more. Unstated confidence is `null`, not zero.
- **Fields to correct:** object fields that still differ from the nearest known right answer. This is a count. `correctionSeconds` stays `null`, because only a timed session can measure it.

Every report names its prompt, adapter, schema, scorer, provenance and split versions.

## The 48 cases

Eight requests × three replies × two lifecycles run through the real scene route. In the second lifecycle, the designer moves another object, the cancelled attempt arrives late and is refused, and the retry is scored against the current scene. The designer's move and the credit balance must be unchanged, and outside calls are blocked.

## The benchmark

There are 14 development families and 28 held-out families, from 21 invented briefs. Loading fails if a source appears in both splits, if a family is client work or lacks evaluation rights, or if anything differs from the frozen digest. A ranker sees the request, the scene and the candidate replies, never the expected answer.

| Baseline, 28 held-out families | Right | Fields to correct | Severe errors |
| --- | --- | --- | --- |
| Rules | 24 | 4 | 0 |
| Retrieval | 18 | 7 | 5 |

A comparison gives a 95% paired bootstrap interval and returns `inconclusive` when the interval spans the proposed 20% bar. Any new severe error means it is below the bar.

**No ranker has been evaluated.** The proposed bar is 20% less correction *time*, and this measures fields, so it cannot show that the bar was met. With only 4 fields left after the rules baseline, the benchmark also has little room to show an improvement. The requests, candidates and baselines come from the same author, so these numbers are a check on the machinery, not evidence of quality.

```bash
npx tsx script/evaluate-intent.ts > evals/intent/results.json
```

Not run: any model, participants, timed corrections, real project requests, and independent review of the hand-written scores.

## Rollback

Remove `shared/intent-eval/`, `evals/intent/`, the script and the test. Nothing in the product uses them.
