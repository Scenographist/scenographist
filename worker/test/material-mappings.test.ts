import { expect, it } from "vitest";
import doc from "../../docs/material-mappings.md?raw";
import { textureTransfers } from "../../shared/export/appearance-intent";
import { boxGlb } from "../../shared/export/box-glb";
import { linearColor } from "../../shared/materials";
import { evaluatePlanarCad } from "../../shared/native-cad/planar";
import { writeNativeGlb } from "../../shared/native/glb";
import type { Scene } from "../../shared/scene";
import { usdLookScene } from "../../tests/fixtures/exports/usd-look";
import { readGlbJson, writeLayoutGlb } from "../services/export/glb";
import { nativeCadGlb } from "../services/export/native-cad-glb";
import { writeLayoutUsda, writeLightsUsda, writeLooksUsda } from "../services/export/usda";

/** The rows of the table under a heading of docs/material-mappings.md, by input. */
function table(heading: string) {
  const section = doc.split(/^## /m).find((s) => s.startsWith(`${heading}\n`))!;
  const rows = section.split("\n").filter((l) => l.startsWith("| `")).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) expect(row.every(Boolean)).toBe(true);
  const byInput = new Map(rows.map((r) => [r[0].replaceAll("`", ""), r]));
  expect(byInput.size).toBe(rows.length);
  return byInput;
}
/** Every value of a material except its name and the IDs in its extras. */
function inputs(value: object, path = ""): string[] {
  return Object.entries(value).flatMap(([key, v]) => {
    if (!path && (key === "name" || key === "extras")) return [];
    return v && typeof v === "object" && !Array.isArray(v) ? inputs(v, `${path}${key}.`) : [path + key];
  });
}
const surfaces = (glb: Uint8Array) => readGlbJson(glb).materials as { pbrMetallicRoughness: { baseColorFactor: number[]; metallicFactor: number; roughnessFactor: number } }[];
const sorted = (values: Iterable<string>) => Array.from(new Set(values)).sort();

/** The fixture scene, with a wash light and an object of no material beside its profile light. */
function mixedScene(): Scene {
  const scene = usdLookScene(), light = scene.objects.find((o) => o.kind === "fixture")!;
  scene.objects.push({ ...light, id: "fixture-b", params: { ...light.params, type: "wash" } });
  scene.objects.push({ ...scene.objects[0], id: "plain", material: null, asset: null, provenance: "exact" });
  return scene;
}

it("has a row for every glTF material input that a writer writes, and no other", async () => {
  const native = writeNativeGlb({ version: 1, units: "m", id: "entry", revision: 0, name: "Entry", kind: "frame", width: 3, height: 2, depth: 0.1, openingWidth: 2, openingHeight: 1.5 });
  const cad = await nativeCadGlb(evaluatePlanarCad({ version: 2, units: "m", id: "panel", revision: 0, tolerance: 1e-7, workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
    profile: { id: "outline", outer: [[0, 0], [2, 0], [0, 1], [0, 0]], holes: [] }, extrusion: { id: "thickness", distance: 0.1 }, pockets: [] }));
  const layout = surfaces(writeLayoutGlb(mixedScene(), true)), parts = [...surfaces(native.bytes), ...surfaces(cad.bytes)], box = surfaces(boxGlb({ width: 1, height: 1, depth: 1 }));
  expect(sorted([...layout, ...parts, ...box].flatMap((m) => inputs(m)))).toEqual(sorted(table("glTF").keys()));
  // The fixed values that the table states.
  for (const m of [...layout.slice(0, 2), ...box]) expect(m.pbrMetallicRoughness).toMatchObject({ metallicFactor: 0, roughnessFactor: 0.85 });
  for (const m of parts) expect(m.pbrMetallicRoughness).toMatchObject({ metallicFactor: 0, roughnessFactor: 0.8 });
  expect(layout[0].pbrMetallicRoughness.baseColorFactor).not.toEqual(layout[1].pbrMetallicRoughness.baseColorFactor);
  for (const m of [...layout, ...parts, ...box]) expect(m.pbrMetallicRoughness.baseColorFactor[3]).toBe(1);
});

it("has a row for every USD look and light input that a writer writes, and no other", () => {
  const scene = mixedScene(), values = (text: string, input: string) => sorted(Array.from(text.matchAll(new RegExp(`${input} = (.+)`, "g")), (m) => m[1]));
  const written: string[] = [];
  for (const look of [false, true]) {
    const lights = writeLightsUsda(scene, look), text = [writeLayoutUsda(scene, look), lights, ...(look ? [writeLooksUsda(scene)] : [])].join("\n");
    written.push(...Array.from(text.matchAll(/\b((?:inputs|primvars):[\w:]+)/g), (m) => m[1]));
    expect(values(lights, "inputs:intensity")).toEqual(["1000"]);
    expect(values(lights, "inputs:radius")).toEqual(["5"]);
    expect(values(lights, "cone:angle")).toEqual(["13"]);
    expect(values(lights, "cone:softness")).toEqual(["0.05", "0.4"]);
    expect(values(lights, "inputs:color")).toEqual([look ? "(0.2158605, 0.2158605, 0.2158605)" : "(0.2159, 0.2159, 0.2159)"]);
  }
  expect(sorted(written)).toEqual(sorted(table("USD").keys()));
});

it("states the colour space that each input has", () => {
  for (const heading of ["glTF", "USD"]) table(heading).forEach((row, input) =>
    expect(row[4], input).toBe(/color/i.test(input) ? "Linear Rec. 709, decoded from sRGB" : "Data"));
  expect(linearColor("#808080")[0]).toBeCloseTo(0.2158605, 7);
  expect(Object.fromEntries(Array.from(table("Textures"), ([role, row]) => [role, row[1].replaceAll("`", "")]))).toEqual(textureTransfers);
});
