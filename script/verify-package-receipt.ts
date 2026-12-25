/**
 * Check a delivered package folder against its receipt, offline.
 *   node --import tsx script/verify-package-receipt.ts RECEIPT.json PACKAGE_DIRECTORY TRUSTED_SHA256
 * RECEIPT.json is the `receipt` object. The digest must come by another route.
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { verifyPackageReceipt } from "../shared/export/package-receipt";

const [path, root, trusted] = process.argv.slice(2);
if (!path || !root || !trusted) throw new Error("Usage: node --import tsx script/verify-package-receipt.ts RECEIPT.json PACKAGE_DIRECTORY TRUSTED_SHA256");
const files = new Map<string, Uint8Array>();
let left = 256 * 1024 * 1024;
async function walk(folder: string) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const at = join(folder, entry.name), name = relative(root, at).split(sep).join("/");
    if (entry.isDirectory()) { await walk(at); continue; }
    if (!entry.isFile()) throw new Error(`${name}: links and special files are not accepted`);
    left -= (await lstat(at)).size;
    if (left < 0 || files.size >= 512) throw new Error("The package is larger than a receipt can cover");
    files.set(name, await readFile(at));
  }
}
await walk(root);
const { ok, problems, receipt } = await verifyPackageReceipt(JSON.parse(await readFile(path, "utf8")), trusted, files);
console.log(JSON.stringify({ ok, problems, packageId: receipt.packageId, sequence: receipt.sequence, take: receipt.source.take, recipient: receipt.recipient, purpose: receipt.purpose, receiverResult: receipt.receiverResult, limitations: receipt.limitations }, null, 2));
if (!ok) process.exitCode = 1;
