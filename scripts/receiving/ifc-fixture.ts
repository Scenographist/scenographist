/**
 * Writes the BIM pack's IFC for the #140/#148 contract scene (#148, file
 * validity only). Usage:
 *   node --import tsx scripts/receiving/ifc-fixture.ts <export-fixtures>/contracts <out dir>
 *
 * scripts/export-fixtures.ts already writes the contract scene and its BIM
 * schedule files (`bim/schedule.csv`, `bim/schedule-map.json`), but not
 * `bim/scene.ifc`, the file the schedule map's GlobalIds point to. This runs
 * the production `ifc` contributor's plan and write on the same frozen scene
 * (`scene-snapshot.json`), exactly as the export queue does, and records the
 * planned fidelity beside it. Nothing here changes the scene or the writer.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Scene } from "../../shared/scene";
import { contributor, type ExportContext } from "../../worker/services/export/registry";
import "../../worker/services/export/contributors";

const [contracts, out] = process.argv.slice(2);
if (!contracts || !out) throw new Error("Usage: ifc-fixture.ts <contracts dir> <out dir>");
const snapshot = readFileSync(join(contracts, "scene-snapshot.json"));
const scene = JSON.parse(snapshot.toString("utf8")) as Scene;
const writer = contributor("ifc");
if (!writer) throw new Error("Missing production contributor ifc");
// The ifc contributor is pure: it loads nothing and reads no storage.
const ctx = { userId: "u", sceneId: scene.id, scene, options: {}, env: {} } as unknown as ExportContext;
const sha = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");
const planned = [];
for (const file of writer.plan(scene, undefined)) {
  const bytes = await writer.write(file.path, scene, undefined, ctx);
  mkdirSync(dirname(join(out, file.path)), { recursive: true });
  writeFileSync(join(out, file.path), bytes);
  planned.push({ ...file, bytes: Buffer.byteLength(bytes), sha256: sha(bytes) });
}
writeFileSync(
  join(out, "plan.json"),
  JSON.stringify({ contributor: writer.id, sceneSha256: sha(snapshot), files: planned }, null, 2),
);
console.log(`Wrote ${planned.map((f) => f.path).join(", ")} to ${out}`);
