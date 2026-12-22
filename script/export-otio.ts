import { readFile, lstat, realpath, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { canonicalJson, sha256Hex } from "../shared/export/take-publication";
import { buildEditorial, editorialPlan } from "../shared/export/editorial";

const [descriptor, dir, expected] = process.argv.slice(2);
if (!descriptor || !dir || !expected) throw new Error("Usage: node --import tsx script/export-otio.ts PLAN.json PACKAGE_DIRECTORY TRUSTED_PLAN_SHA256");
const spec = await lstat(descriptor);
if (!spec.isFile() || spec.size > 8 * 1024 * 1024) throw new Error("Invalid or oversized editorial plan");
const plan = editorialPlan.parse(JSON.parse(await readFile(descriptor, "utf8")));
if (await sha256Hex(canonicalJson(plan)) !== expected) throw new Error("Editorial plan digest mismatch");
if (plan.inventory.reduce((n, f) => n + f.bytes, 0) > 256 * 1024 * 1024) throw new Error("Editorial media byte budget exceeded");
const base = await realpath(dir);
const bytes = new Map<string, Uint8Array>();
for (const member of plan.inventory) {
  const path = resolve(base, member.path);
  if (!path.startsWith(base + sep)) throw new Error("Media outside the package");
  const entry = await lstat(path).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!entry) continue; // The writer names the missing shot and exact requested frame.
  if (!entry.isFile() || entry.size !== member.bytes || await realpath(path) !== path) throw new Error(`Invalid media member ${member.path}`);
  bytes.set(member.path, await readFile(path));
}
const output = await buildEditorial(plan, expected, bytes);
await writeFile(resolve(base, "edit.otio"), JSON.stringify(output.timeline, null, 2), { flag: "wx" });
console.log(JSON.stringify(output.receipt, null, 2));
