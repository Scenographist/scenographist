/**
 * Offline corpus evaluation (#375, #394): authored rules and any recorded
 * baseline responses on the held-out briefs. Calls no model and spends nothing.
 *
 *   npx tsx script/evaluate-corpus.ts [recordings.json] > results.json
 *
 * Without a recordings file the pinned baseline reads as missing for every
 * brief. Output is aggregates plus sanitized failure examples; fixture only.
 */
import { readFileSync } from "node:fs";
import { authoredExamples } from "../evals/corpus/examples";
import { heldOutBriefs } from "../evals/corpus/heldout";
import { evaluate, exportResults, loadHeldOut, recordedRunner, rulesRunner } from "../shared/corpus/evaluate";

const recordings = process.argv[2]
  ? JSON.parse(readFileSync(process.argv[2], "utf8"))
  : { schema: "scenographist.baseline-recordings/v1", model: "unpinned", listVersion: "none", recordings: [] };
const briefs = loadHeldOut(heldOutBriefs, authoredExamples.map((e) => e.familyId));
process.stdout.write(`${JSON.stringify(exportResults(evaluate([rulesRunner, recordedRunner(recordings)], briefs)), null, 2)}\n`);
