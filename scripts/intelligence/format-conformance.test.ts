/** Cross-format geometry conformance (SCENO-INT-40, #620). Synthetic scene, real exporters. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { checkFiles, conformanceReceipt, conforms, expectedCorners, exportFiles, FORMATS, SCENE, TOLERANCE_M, type Files, type Format } from "./format-conformance";

const good = exportFiles();
const object = (id: string) => SCENE.objects.find((o) => o.id === id)!;
/** Replace text in one exported file, and fail if nothing changed. */
function edit(format: Format, change: (text: string) => string): Files {
  if (format === "mvr") {
    const files = unzipSync(good.mvr), name = "GeneralSceneDescription.xml", before = strFromU8(files[name]), after = change(before);
    assert.notEqual(after, before, "the edit changed nothing");
    return { ...good, mvr: zipSync({ ...files, [name]: strToU8(after) }) };
  }
  const before = strFromU8(good[format]), after = change(before);
  assert.notEqual(after, before, "the edit changed nothing");
  return { ...good, [format]: strToU8(after) };
}
/** Rewrite the JSON chunk of the GLB. */
function editGlb(change: (gltf: any) => void): Files {
  const view = new DataView(good.glb.buffer, good.glb.byteOffset), length = view.getUint32(12, true);
  const gltf = JSON.parse(strFromU8(good.glb.subarray(20, 20 + length)));
  change(gltf);
  let json = JSON.stringify(gltf);
  json += " ".repeat((4 - (strToU8(json).length % 4)) % 4);
  const body = strToU8(json), rest = good.glb.subarray(20 + length), out = new Uint8Array(20 + body.length + rest.length), w = new DataView(out.buffer);
  [0x46546c67, 2, out.length, body.length, 0x4e4f534a].forEach((v, i) => w.setUint32(i * 4, v, true));
  out.set(body, 20); out.set(rest, 20 + body.length);
  return { ...good, glb: out };
}
/** Only `format` fails. */
function caught(files: Files, format: Format, why = "") {
  const results = checkFiles(files);
  assert.deepEqual(results.filter((r) => !conforms(r)).map((r) => r.format), [format], why);
  return results.find((r) => r.format === format)!;
}

test("the oracle agrees with a case worked out by hand", () => {
  // 2 x 4 x 6 box at (10, 20, 30). A quarter turn about X takes +Y to +Z, then one about Y takes +Z to +X.
  const box = { ...object("deck"), position: { x: 10, y: 20, z: 30 }, size: { width: 2, height: 4, depth: 6 }, rotation: { x: 90, y: 90, z: 0 } };
  const corners = expectedCorners(box).map((p) => p.map((v) => Math.round(v * 1e9) / 1e9));
  // So height lies along X, depth along Y and width along Z.
  assert.deepEqual([0, 1, 2].map((i) => [Math.min(...corners.map((c) => c[i])), Math.max(...corners.map((c) => c[i]))]), [[8, 12], [17, 23], [29, 31]]);
  // Corner (+1, +2, +3): after X (1, -3, 2), after Y (2, -3, -1).
  assert.deepEqual(corners[7], [12, 17, 29]);
});

test("every exporter places the same scene the same way", () => {
  const results = checkFiles(good);
  assert.deepEqual(results.map((r) => [r.format, r.expected, r.found, r.missing, r.unexpected, r.error]),
    [["dxf", 6, 6, [], [], null], ["glb", 6, 6, [], [], null], ["ifc", 6, 6, [], [], null], ["mvr", 3, 3, [], [], null], ["usd", 4, 4, [], [], null]]);
  for (const r of results) assert.ok(r.maxDeviation! < TOLERANCE_M / 10, `${r.format} ${r.maxDeviation}`);
});

test("a wrong unit or up-axis declaration is caught", () => {
  caught(edit("usd", (t) => t.replace("metersPerUnit = 0.01", "metersPerUnit = 1")), "usd");
  caught(edit("usd", (t) => t.replace('upAxis = "Y"', 'upAxis = "Z"')), "usd");
  caught(edit("ifc", (t) => t.replace(".LENGTHUNIT.,$,", ".LENGTHUNIT.,.MILLI.,")), "ifc");
  caught(edit("dxf", (t) => t.replace("$INSUNITS\n70\n6\n", "$INSUNITS\n70\n4\n")), "dxf");
  caught(edit("mvr", (t) => t.replace(/<Matrix>(.*?)\{([^{}]*)\}<\/Matrix>/g, (_, rows, o) => `<Matrix>${rows}{${o.split(",").map((v: string) => Number(v) / 1000)}}</Matrix>`)), "mvr");
});

test("swapped, mirrored and unconverted axes are caught", () => {
  // DXF points left Y up, and points mirrored along X.
  const points = (change: (p: string[]) => string[]) => (t: string) =>
    t.replace(/^( *1[0-3])\n(.*)\n( *2[0-3])\n(.*)\n( *3[0-3])\n(.*)$/gm, (_, a, x, b, y, c, z) => { const p = change([x, y, z]); return [a, p[0], b, p[1], c, p[2]].join("\n"); });
  caught(edit("dxf", points(([x, y, z]) => [x, z, String(-Number(y))])), "dxf");
  caught(edit("dxf", points(([x, y, z]) => [String(-Number(x)), y, z])), "dxf");
  caught(editGlb((g) => g.nodes.forEach((n: any) => { n.translation[2] *= -1; })), "glb");
  caught(edit("mvr", (t) => t.replace(/<Matrix>\{([^}]*)\}\{([^}]*)\}/g, "<Matrix>{$2}{$1}")), "mvr");
});

test("a wrong rotation order or direction is caught", () => {
  caught(edit("usd", (t) => t.replaceAll("rotateXYZ", "rotateZYX")), "usd");
  caught(editGlb((g) => g.nodes.forEach((n: any) => { n.rotation = [-n.rotation[0], -n.rotation[1], -n.rotation[2], n.rotation[3]]; })), "glb");
});

test("dropped, extra, renamed and doubly placed objects are caught", () => {
  assert.deepEqual(caught(editGlb((g) => { g.scenes[0].nodes.shift(); }), "glb").missing, ["deck"]);
  assert.deepEqual(caught(editGlb((g) => { g.scenes[0].nodes.push(0); }), "glb").unexpected, ["deck"]);
  assert.deepEqual(caught(edit("usd", (t) => t.replace('scenographist:id = "deck"', 'scenographist:id = "other"')), "usd").missing, ["deck"]);
  // A 3DFACE box fewer.
  const face = /( *0\n3DFACE\n(?:(?! *0\n)[^\n]*\n[^\n]*\n)*){6}/;
  assert.equal(caught(edit("dxf", (t) => t.replace(face, "")), "dxf").found, 5);
  // Node parenting on top of world positions applies the parent twice.
  caught(editGlb((g) => { g.nodes[0].children = [1]; g.scenes[0].nodes = g.scenes[0].nodes.filter((n: number) => n !== 1); }), "glb");
});

test("a hidden object reaching any file is caught", () => {
  const shown = { ...SCENE, objects: SCENE.objects.map((o) => ({ ...o, visible: true })) };
  const failed = checkFiles(exportFiles(shown)).filter((r) => !conforms(r)).map((r) => r.format);
  assert.deepEqual(failed, ["dxf", "glb", "ifc", "usd"]); // MVR carries the rig only
});

test("unreadable files fail and are not skipped", () => {
  for (const format of FORMATS) {
    const result = caught({ ...good, [format]: strToU8("nonsense") }, format);
    assert.ok(result.error);
    assert.equal(result.maxDeviation, null);
  }
  caught(edit("dxf", (t) => t.replace("3DFACE", "LINE")), "dxf");
  caught(edit("usd", (t) => t.replaceAll("rotateXYZ", "orient")), "usd");
});

test("the receipt is valid, bound to the bytes, and fails with the check", () => {
  const at = { testedSha: "1".repeat(40), measuredAt: "2026-12-22T00:00:00Z" };
  const receipt = conformanceReceipt(good, checkFiles(good), at);
  assert.equal(receipt.outcome, "passed");
  assert.equal(receipt.oracle.independent, false);
  assert.equal(receipt.inputs.length, 5);
  assert.deepEqual(conformanceReceipt(good, checkFiles(good), at), receipt);
  for (const bad of [edit("usd", (t) => t.replace("metersPerUnit = 0.01", "metersPerUnit = 1")), { ...good, ifc: strToU8("x") }, editGlb((g) => { g.scenes[0].nodes.push(0); })])
    assert.equal(conformanceReceipt(bad, checkFiles(bad), at).outcome, "failed");
});
