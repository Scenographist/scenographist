/**
 * Runs the offline intent benchmark (#555). Calls no model and spends nothing.
 *
 *   npx tsx script/evaluate-intent.ts > evals/intent/results.json
 *   npx tsx script/evaluate-intent.ts --digest     # what FROZEN_DIGEST would be
 */
import { families, FROZEN_DIGEST } from "../evals/intent/families";
import { benchmarkDigest } from "../shared/intent-eval/benchmark";
import { baselineReport } from "../shared/intent-eval/report";

if (process.argv.includes("--digest")) console.log(await benchmarkDigest(families));
else process.stdout.write(`${JSON.stringify(await baselineReport(families, FROZEN_DIGEST), null, 2)}\n`);
