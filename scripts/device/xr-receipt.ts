/** node --import tsx scripts/device/xr-receipt.ts <run.json>. Reads one local file, sends nothing. Exit 0 only when complete and inside the declared limits. */
import { readFileSync, statSync } from "node:fs";
import { checkXrRun } from "../../shared/xr/receipt-check";

const [file, ...extra] = process.argv.slice(2);
let check = checkXrRun(null);
try {
  if (!file || extra.length || statSync(file).size > 1024 * 1024) throw new Error();
  check = checkXrRun(JSON.parse(readFileSync(file, "utf8")));
} catch {
  check = { ...check, missing: ["Give one readable JSON file of at most 1 MB"] };
}
console.log(JSON.stringify(check, null, 2));
process.exitCode = check.withinLimits ? 0 : 1;
