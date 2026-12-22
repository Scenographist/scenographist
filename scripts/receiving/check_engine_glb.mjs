import { readFile } from "node:fs/promises";
import { join } from "node:path";
import validator from "gltf-validator";

const [root] = process.argv.slice(2);
if (!root) throw new Error("Usage: node scripts/receiving/check_engine_glb.mjs CASE_DIRECTORY");
let failed = false;
for (const target of ["godot4", "unity6", "ue5"]) {
  for (const file of ["scene.glb", "collision.glb"]) {
    const report = await validator.validateBytes(new Uint8Array(await readFile(join(root, target, "engine", file))), { maxIssues: 20 });
    const { numErrors, numWarnings } = report.issues;
    console.log(JSON.stringify({ target, file, numErrors, numWarnings, scope: "format_check" }));
    if (numErrors || numWarnings) failed = true;
  }
}
if (failed) process.exitCode = 1;
