/**
 * Offline withdrawal report for an archived corpus snapshot.
 * node --import tsx script/report-corpus-withdrawal.ts examples.json request.json
 */
import { readFileSync } from "node:fs";
import { applyCorpusWithdrawal } from "../shared/corpus/withdrawal";

async function main() {
  const [examplesPath, requestPath] = process.argv.slice(2);
  if (!examplesPath || !requestPath) {
    throw new Error("Usage: report-corpus-withdrawal.ts examples.json request.json");
  }
  const examples = JSON.parse(readFileSync(examplesPath, "utf8"));
  if (!Array.isArray(examples)) throw new Error("Expected an array of archived corpus examples");
  const request: unknown = JSON.parse(readFileSync(requestPath, "utf8"));
  const result = await applyCorpusWithdrawal(examples, request);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
