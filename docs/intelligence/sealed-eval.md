# Sealed local model evaluation (SCENO-INT-29, #609)

`scripts/intelligence/sealed-eval.mjs` checks that a local model evaluation was fair, and scores it. It has no npm dependencies, runs no model and makes no network calls.

The contract is `sceno.intelligence.sealed-eval/v1`. It is provisional until #583 (SCENO-INT-03) publishes the closed shared schemas. Every document is closed: an unknown or missing field is refused.

## Documents

| Kind | Who holds it | What it pins |
|---|---|---|
| `suite` | runner and scorer | Task prompts, the oracle kind (`exact` or `set`) and the immutable `startSha` (a full 40-hex commit). It has no answers; an `answers` field is refused. |
| `oracle` | scorer only | Hidden answers per task, sealed to `digest(suite)`, plus a `SCENO-CANARY-<32 hex>` canary. |
| `plan` | both | `suiteDigest`, `startSha`, the model (`id`, weights SHA-256, `generation`), the runtime (`name`, `version`), a 32-bit `seed`, budgets (output tokens, wall ms, tool calls) and the arms. |
| `run` | runner | Arm, `producedBy`, the pinned values copied from the plan, `corpusDigest` (retrieval only), and per-task output and usage. |
| `corpus` | runner, then scorer | The documents a retrieval run read. |
| `score` | scorer | Per-task verdicts, pass count, contamination findings and the digests of the plan, run and oracle. |

Digests are SHA-256 over canonical JSON: keys sorted at every level, no whitespace.

## Rules

- **Fair comparison:** a run must match the plan in `startSha`, model, runtime, seed and budgets. Only the arm may differ. The baseline and retrieval arms may not use tools. A retrieval run must hand the scorer the corpus whose digest it recorded.
- **Independent scoring:** the scorer refuses a run whose `producedBy` is its own identity.
- **Verdicts:**
  - `pass` or `fail`: `exact` compares lower case with whitespace collapsed; `set` compares one item per line, ignoring order.
  - `budget-exceeded`: any budget is over.
  - `missing`: no result for the task.
  - `contaminated`: see below.
- **Contamination:** three checks.
  1. A hidden answer appears in a public prompt.
  2. A hidden answer appears in the retrieval corpus.
  3. The canary appears in a model output.

  Answers under 12 normalised characters cannot be searched for reliably, so they are listed as `unchecked` rather than treated as clean.
- **Comparison:** `compare` lists pass counts per arm with the difference from baseline. It refuses scores from different plans or oracles, or the same arm twice.

## Executed fixture comparison

`fixture-evaluation.mjs` connects the sealed scorer to the local fixture
runtime. A separate evaluator calls `sealFixtureInputs` with the oracle to
screen the public suite and retrieval corpus before execution. The runner
receives the public-input seal and its expected digest from the trusted
controller. The oracle stays with the evaluator. The runner verifies the full
starting commit from local Git, the plan and model bytes, and the memory and
context budgets. Each arm receives a fresh instance of the same pinned mock
adapter. Baseline gets the prompt, retrieval can see one bounded public
document, and the tools arm can ask only for a bounded integer sum. Tool calls
and runner wall time are recorded.

The scorer uses the independently held oracle commitment and the execution
receipt. It withholds comparison when the public screen fails, a canary
appears or a run carries unrelated results. Substring screening has limited
coverage for short answers and paraphrases. The executed fixture requires
complete coverage of its own literal screen. Its comparison excludes raw
prompts, hidden answers and model outputs.

Run `node --test scripts/intelligence/fixture-evaluation.test.mjs`. The
synthetic comparison observes 1/3 passes at baseline, 2/3 with retrieval
and 2/3 with tools. It records 8/12/14 mock output tokens and 0/0/1 tool calls.
The injected timing fixture advances 15 ms per arm. A separate adapter
repeats the same protocol under its own pinned runtime identity. These
results describe hand-authored fixtures and modeled timing. Admission of
real generations and performance measurements on real weights remain open.

## Commands

```bash
node scripts/intelligence/sealed-eval.mjs seal-check --suite s.json --oracle o.json [--corpus c.json]
node scripts/intelligence/sealed-eval.mjs score --suite s.json --plan p.json --run r.json --oracle o.json --scorer <id> [--corpus c.json]
node scripts/intelligence/sealed-eval.mjs compare --plan p.json score-a.json score-b.json
```

Exit codes: `0` clean; `1` refused or contaminated; `2` unusable input.

## Fixtures and tests

`scripts/intelligence/fixtures/sealed-eval/` holds three tasks about this repository at `9f0cde6`, with baseline, retrieval and tools runs and a clean and a leaky corpus. `node --test scripts/intelligence/sealed-eval.test.mjs` checks the following, with hand-written expectations:

- the verdicts per arm (2/3, 3/3, and 2/3 with one budget overrun);
- pinned digests;
- byte-identical repeat scoring;
- negatives for self-scoring, each pinned value, tools in baseline, the missing or wrong corpus, a leaky corpus, the canary, answer leaks into the suite, a stale or incomplete oracle, plan field errors and bad comparisons;
- CLI exit codes.

## Dependencies not yet bound

- **SCENO-INT-23 (#603):** the executed comparison verifies the pinned Git commit locally. The repository graph is a separate evidence source.
- **SCENO-INT-24 (#604):** `model.generation` is `null` until an approved generation record exists. Once it does, a plan should require it and verify it against the admitted generation's signed manifest.
- **#583:** field names will move to the shared closed schemas when they land.

## Limitations

- The module checks evaluation records. It does not run models, so the measured outputs, usage and timings are whatever the runner reports. Budgets are judged on reported usage, so a dishonest runner is caught only by the sealed oracle and the canary, not by metering. SCENO-INT-34 (#614) supplies the metered local runtime.
- Leak detection is substring matching after normalisation. Paraphrased answers and answers under 12 characters are not detected.
- The canary only detects contamination if the oracle file itself leaked into training or context.

## Failure handling and rollback

Invalid documents are refused with every problem listed, and nothing is partly scored. The module writes no files.

The CI change is one `node --test scripts/intelligence/*.test.mjs` step, shared with the other SCENO-INT adapters. To roll back, revert this PR: the module, fixtures and docs are self-contained, and no production code imports them.
