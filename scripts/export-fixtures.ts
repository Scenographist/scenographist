/**
 * Writes representative native exports from fixed sample scenes, for the
 * independent parsers in scripts/validate_exports.py (CI job
 * "export-parsers"). Usage: npx tsx scripts/export-fixtures.ts <out dir>
 *
 * The scene covers what the writers branch on: plain and rotated boxes, an
 * object with a generated asset, a lighting bar with a profile and a moving
 * head, and a camera. expected.json records what the parsers must find.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Scene, SceneObject } from "../shared/scene";
import { writeIfcGeometryFixtures, writeIfcVoidFixtures } from "./ifc-fixtures";
import { rigMvr } from "../shared/export/mvr";
import { fixtureOnBar } from "../shared/lens/stage/sightlines";
import { writeIfc } from "../worker/services/export/ifc";
import { writeDxf } from "../worker/services/export/dxf";
import { writeLayoutGlb } from "../worker/services/export/glb";
import { writeValidationFixtures } from "./export-validation/fixtures";
import {
  previsLayers,
  writeAssetsUsda,
  writeCamerasUsda,
  writeLayoutUsda,
  writeLightsUsda,
  writeRootUsda,
} from "../worker/services/export/usda";

const object = (id: string, over: Partial<SceneObject>): SceneObject => ({
  id,
  parentId: null,
  name: id,
  group: "set",
  role: "",
  kind: "box",
  params: {},
  position: { x: 0, y: 0.5, z: 0 },
  size: { width: 1, depth: 1, height: 1 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "blockout",
  provenance: "exact",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
  ...over,
});
// LX1: 10 m long at (0, 7, -2), yawed 15°. Fixtures hang where the Stage lens puts them.
const bar = object("lx1", { name: "LX1", group: "lights", kind: "lighting_position", params: { type: "bar", label: "LX1", length: 10, height: 7 }, position: { x: 0, y: 7, z: -2 }, size: { width: 10, depth: 0.1, height: 0.1 }, rotation: { x: 0, y: 15, z: 0 } });
const fixture = (id: string, name: string, type: string, channel: number, offset: number) =>
  object(id, {
    name,
    group: "lights",
    kind: "fixture",
    position: fixtureOnBar(bar, offset),
    size: { width: 0.3, depth: 0.3, height: 0.4 },
    params: {
      type, mode: type === "moving head" ? "Basic" : "1ch", channel, universe: 1, address: channel * 10 - 9,
      colour: "#ffcc88", purpose: "Front light", positionId: "lx1", offset, focus: { x: 1, y: 0, z: 1 }, beamAngle: 26,
    },
  });

export const sampleScene: Scene = {
  id: "fixture-scene",
  projectId: "fixture-project",
  title: "Export fixture",
  discipline: "stage",
  bounds: { width: 20, depth: 14, height: 10 },
  revision: 7,
  settings: {},
  objects: [
    object("deck", { name: "Deck", size: { width: 8, depth: 4, height: 0.4 }, position: { x: 0, y: 0.2, z: 0 } }),
    object("flat", { name: "Flat", size: { width: 3, depth: 0.1, height: 3 }, position: { x: -3, y: 1.9, z: -1.5 }, rotation: { x: 0, y: 30, z: 0 } }),
    object("chair", { name: "Chair", group: "props", size: { width: 0.5, depth: 0.5, height: 0.9 }, position: { x: 2, y: 0.85, z: 1 }, provenance: "visual only", status: "draft", asset: "users/u/models/chair.glb" }),
    bar,
    fixture("f1", "Profile 1", "profile", 1, 2),
    fixture("f2", "Mover 2", "moving head", 2, 6),
    object("cam", {
      name: "Camera A", group: "cameras", kind: "camera", position: { x: 0, y: 1.6, z: 8 }, size: { width: 0.3, depth: 0.5, height: 0.3 },
      params: { sensorFormat: "Super 35", sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 35, focusDistance: 6, aperture: 2.8, aspect: "2.39:1" },
    }),
  ],
};

const out = process.argv[2];
if (!out) throw new Error("Usage: tsx scripts/export-fixtures.ts <out dir>");
mkdirSync(join(out, "usd"), { recursive: true });
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
writeFileSync(join(out, "rig.mvr"), rigMvr(sampleScene, { uuid }));
writeFileSync(join(out, "scene.ifc"), writeIfc(sampleScene, "2026-12-08T00:00:00Z"));
writeFileSync(join(out, "scene.dxf"), writeDxf(sampleScene));
writeFileSync(join(out, "layout.glb"), writeLayoutGlb(sampleScene));
const layers: Record<string, string> = {
  "root.usda": writeRootUsda(sampleScene),
  "layout.usda": writeLayoutUsda(sampleScene),
  "assets.usda": writeAssetsUsda(sampleScene),
  "lights.usda": writeLightsUsda(sampleScene),
  "cameras.usda": writeCamerasUsda(sampleScene),
};
for (const name of ["root.usda", ...previsLayers(sampleScene)]) writeFileSync(join(out, "usd", name), layers[name]);
const drawn = sampleScene.objects.filter((o) => o.kind !== "camera");
writeFileSync(
  join(out, "expected.json"),
  JSON.stringify(
    {
      fixtures: [
        { name: "Profile 1", channel: 1, address: 1, aimed: true, focus: { x: 1, y: 0, z: 1 } },
        { name: "Mover 2", channel: 2, address: 11, aimed: false, focus: { x: 1, y: 0, z: 1 } },
      ],
      boxes: drawn.map((o) => ({ id: o.id, name: o.name, size: o.size })),
      cameras: ["Camera A"],
      usdLayers: ["root.usda", ...previsLayers(sampleScene)],
    },
    null,
    2,
  ),
);
writeIfcGeometryFixtures(join(out,"ifc-parametric"));
writeIfcVoidFixtures(join(out, "ifc-voids"));
console.log(`Wrote exports to ${out}`);
await writeValidationFixtures(sampleScene, out);
