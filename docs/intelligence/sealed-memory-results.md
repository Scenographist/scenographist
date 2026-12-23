# Sealed results for the memory and curriculum loop

`scripts/intelligence/sealed-memory-results.mjs` connects sealed evaluation (SCENO-INT-29, #609) to the memory loop (SCENO-INT-32, #612) and the curriculum loop (SCENO-INT-37, #617). It builds the evaluation receipts that `VerifiedMemory` looks up before it promotes, assesses or compares a knowledge generation.

It runs no model, reads no files and makes no network calls. The tests use synthetic model outputs, so they show that the parts fit together. They say nothing about how well any model performs.

## Use

1. `memoryCorpus(generation, entries, shared)` returns the retrieval corpus for one generation: the shared documents, then exactly that generation's entries.
2. A runner makes one `retrieval` run per generation, all under one suite and plan.
3. `sealedMemoryReceipt({ repository, admissionEpoch, purpose, tasks, suite, oracle, plan, scorer, runs })` scores each run with the hidden oracle. It returns `{ digest, receipt, provenance }`.
4. The owner's catalogue stores `receipt` under `digest`. `VerifiedMemory.promote`, `assess` or `compare` is then called with the digest.

| `purpose` | Generations measured |
| --- | --- |
| `promotion` | candidate and parent, plus the first approved generation when it is not the parent |
| `curriculum` | the active generation |
| `comparison` | the active generation and one ancestor |

`tasks` is the full catalogue the `VerifiedMemory` was built with. `provenance` names the suite, plan, oracle, run and corpus digests, the starting commit, the model, the runtime, each runner and the scorer.

## How a run is tied to a generation

A run pins its corpus by digest. The corpus must hold every entry of the generation, unchanged, and no other entry. That is the only accepted proof: a statement that a run measured some generation is not an input, and neither is a score.

## What is refused

No partial receipt is returned. `ScoreRefused` lists the reasons.

| Refused | Why |
| --- | --- |
| A run scored by its own runner, or differing from the plan | The sealed scorer refuses it |
| A corpus with a missing, extra or edited entry | The run measured other knowledge |
| Different shared documents between generations | The comparison would measure more than knowledge |
| A leaked answer, a canary, or an answer too short to check | The result may not be the model's own work |
| A task with no result | Dropping a failed task raises a pass rate, and counting it against the parent favours the candidate |
| A suite task outside the catalogue, or a result outside the suite | It cannot be judged for freshness |

An answer that went over budget counts as a failure, because the budget is the same for every run.

## Limits

- One receipt covers one suite, so at most 1,000 tasks.
- Leak checks match text after normalising case and spaces. A paraphrased answer is not detected.
- Usage is whatever the runner reported.
- The module does not decide who may write to the catalogue. As with `VerifiedMemory`, the owner installs it outside the candidate's process.
- A real run needs an admitted model generation (#604) and a metered runtime (#614).

## Check and rollback

```bash
node --test scripts/intelligence/sealed-memory-results.test.mjs
```

Nothing imports this module yet. Reverting its commit removes it, and no stored data changes.
