/**
 * The rules adapter on the frozen #555 families. It was written from the
 * development families only; the held-out result is recorded, never tuned to.
 */
import { describe, expect, it } from "vitest";
import recorded from "../../evals/workflow/adapter-benchmark.json";
import { families, FROZEN_DIGEST } from "../../evals/intent/families";
import { BENCHMARK_VERSION, loadBenchmark, severe, type BenchmarkSplit, type Family } from "../../shared/intent-eval/benchmark";
import { scoreReply, SCORER_VERSION } from "../../shared/intent-eval/score";
import { rulesAdapter, runWorkflow, type WorkflowRun } from "../services/offlineWorkflow";

const reply = (run: WorkflowRun) => {
  if (run.outcome === "proposed") return { kind: "edit", ops: run.rows.flatMap((r) => (r.kind === "operation" && r.op ? [r.op] : [])), confidence: null };
  if (run.outcome === "ambiguous") return { kind: "clarify", about: "other", confidence: null };
  if (run.outcome !== "question") return null;
  const about = ["missing-unit", "protected", "unknown-object"].find((topic) => topic === run.question) ?? "other";
  return { kind: "clarify", about, confidence: null };
};
async function measure(list: Family[], split: BenchmarkSplit) {
  const total: Record<string, number> = {};
  let severeErrors = 0;
  for (const f of list.filter((f) => f.split === split)) {
    const run = await runWorkflow(f.scene, { projectId: f.scene.projectId, purpose: "scene-edit", request: f.request }, rulesAdapter);
    const answer = reply(run), score = answer && scoreReply(f, answer);
    const key = score ? score.outcome : run.outcome;
    total[key] = (total[key] ?? 0) + 1;
    if (score && severe(score)) severeErrors++;
  }
  return { families: Object.values(total).reduce((a, b) => a + b, 0), outcomes: total, severeErrors };
}

describe("the rules adapter on the intent benchmark", () => {
  it.each(["development", "held-out"] as const)("repeats the recorded %s result", async (split) => {
    const list = await loadBenchmark(families, FROZEN_DIGEST);
    expect({ adapter: rulesAdapter.version, benchmark: BENCHMARK_VERSION, scorer: SCORER_VERSION, result: await measure(list, split) })
      .toEqual({ adapter: recorded.adapter, benchmark: recorded.benchmark, scorer: recorded.scorer, result: recorded.results[split] });
  });
});
