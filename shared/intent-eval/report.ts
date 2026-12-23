/** The committed benchmark report (#555): both baselines on the held-out families. */
import { benchmarkDigest, BENCHMARK_VERSION, compareRuns, loadBenchmark, retrievalRanker, rulesRanker, runRanker, severe, type Family } from "./benchmark";
import { SCORER_VERSION, summarise } from "./score";

export async function baselineReport(input: Family[], frozenDigest: string) {
  const families = await loadBenchmark(input, frozenDigest), digest = await benchmarkDigest(families);
  const [rules, retrieval] = [await runRanker(rulesRanker, families), await runRanker(retrievalRanker, families)];
  return {
    schema: "scenographist.intent-benchmark/v1", evidence: "synthetic fixtures; no model, no participants",
    benchmark: BENCHMARK_VERSION, digest, development: families.filter((f) => f.split === "development").length, heldOut: rules.scores.length,
    runs: [rules, retrieval].map((run) => ({
      ranker: run.ranker,
      ...summarise({ prompt: "none", adapter: run.ranker, schema: "scene-operations", scorer: SCORER_VERSION, provenance: "authored synthetic", split: digest }, run.scores),
      severe: run.scores.filter(severe).length,
      errors: run.scores.filter((s) => s.outcome !== "accepted" && s.outcome !== "correct-clarification").map((s) => ({ family: s.caseId, outcome: s.outcome, fieldsToCorrect: s.fieldsToCorrect })),
    })),
    comparison: compareRuns(retrieval, rules),
    rankerEvaluated: null,
  };
}
