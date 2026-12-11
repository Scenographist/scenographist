/**
 * Offline #416 held-out evaluation with mocked responses. Calls no model,
 * spends nothing, writes to stdout only.
 *
 *   npx tsx script/evaluate-spatial.ts [samples] > spatial-report.json
 */
import { heldOutSpatial } from "../evals/spatial/doorway-fixture";
import { correctMock } from "../evals/spatial/mock-responses";
import { buildReport, runSuite, timeEvaluation } from "../shared/spatial-eval/runner";

async function main() {
  const samples = Number(process.argv[2] ?? 50);
  const suite = await runSuite(heldOutSpatial, correctMock, [1, 2, 3]);
  const timing = await timeEvaluation(heldOutSpatial[0], correctMock, [0, 10, 100, 1000], samples, () => performance.now());
  const host = { runtime: `node ${process.version}`, platform: `${process.platform}-${process.arch}` };
  process.stdout.write(`${JSON.stringify(buildReport({ fixtures: heldOutSpatial, suite, reviews: [], timing, host }), null, 2)}\n`);
}
void main();
