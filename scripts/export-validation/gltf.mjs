/** Official Khronos validator, with deliberate corruptions proving the gate fails. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import validator from "gltf-validator";

const directory = process.argv[2];
if (!directory) throw new Error("Usage: node scripts/export-validation/gltf.mjs FIXTURE_DIRECTORY");
async function files(root) {
  const out = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) out.push(...await files(path));
    else if (entry.name.endsWith(".glb")) out.push(path);
  }
  return out.sort();
}
const options = { maxIssues: 0, writeTimestamp: false,
  externalResourceFunction: () => Promise.reject(new Error("Native GLB writers must embed all resources")),
  severityOverrides: { ACCESSOR_INDEX_TRIANGLE_DEGENERATE: 0 } };
const results = [];
for (const file of await files(directory)) {
  const bytes = new Uint8Array(await readFile(file));
  const report = await validator.validateBytes(bytes, { ...options, uri: relative(directory, file) });
  // sha256 binds the report to the exact bytes validated (SCENO-INT-10 receipts, #590).
  report.sha256 = createHash("sha256").update(bytes).digest("hex");
  results.push(report);
  console.log(`${report.uri}: ${report.issues.numErrors} errors, ${report.issues.numWarnings} warnings`);
}
assert(results.length >= 5, "Layout, collision and copied GLB fixtures must be exercised");
await writeFile(join(directory, "khronos-report.json"), JSON.stringify({ validator: validator.version(), results }, null, 2));
assert(results.every(r => r.issues.numErrors === 0 && r.issues.numWarnings === 0), "Khronos validation failed; see report");

// Repack independently of the writer under test; corrupt the JSON or binary payload.
const original = new Uint8Array(await readFile(join(directory, "contracts/engine/scene.glb")));
const jsonLength = new DataView(original.buffer).getUint32(12, true);
const json = JSON.parse(new TextDecoder().decode(original.subarray(20, 20 + jsonLength)));
const payload = original.subarray(28 + jsonLength);
function pack(document, binary = payload) {
  const text = Buffer.from(JSON.stringify(document)), padded = Math.ceil(text.length / 4) * 4;
  const bytes = Buffer.alloc(28 + padded + binary.length), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, bytes.length, true);
  view.setUint32(12, padded, true); view.setUint32(16, 0x4e4f534a, true);
  bytes.fill(32, 20, 20 + padded); bytes.set(text, 20);
  view.setUint32(20 + padded, binary.length, true); view.setUint32(24 + padded, 0x004e4942, true);
  bytes.set(binary, 28 + padded); return bytes;
}
const invalid = [];
for (const [name, mutate] of [
  ["missing mesh", d => { d.nodes[0].mesh = 9999; }],
  ["invalid material", d => { d.meshes[0].primitives[0].material = 9999; }],
  ["accessor exceeds buffer", d => { d.accessors[0].count = 99999; }],
  ["wrong position bounds", d => { d.accessors[0].max = [0, 0, 0]; }],
]) {
  const document = structuredClone(json); mutate(document);
  const report = await validator.validateBytes(pack(document), options);
  assert(report.issues.numErrors > 0, `Mutation escaped validator: ${name}`);
  invalid.push({ name, codes: report.issues.messages.filter(m => m.severity === 0).map(m => m.code) });
}
const nan = Uint8Array.from(payload); new DataView(nan.buffer).setFloat32(0, NaN, true);
const nanReport = await validator.validateBytes(pack(json, nan), options);
assert(nanReport.issues.messages.some(m => m.code === "ACCESSOR_INVALID_FLOAT"));
invalid.push({ name: "nonfinite position", codes: ["ACCESSOR_INVALID_FLOAT"] });
const truncated = await validator.validateBytes(original.subarray(0, original.length - 16), options);
assert(truncated.issues.numErrors > 0);
invalid.push({ name: "truncated GLB", codes: truncated.issues.messages.filter(m => m.severity === 0).map(m => m.code) });
await writeFile(join(directory, "khronos-negative-report.json"), JSON.stringify(invalid, null, 2));
console.log(`${results.length} GLBs passed; ${invalid.length} deliberate corruptions rejected`);
