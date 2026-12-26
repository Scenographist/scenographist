/** Original, provider-free parametric IFC corpus. No source geometry oracle
 * imports the exporter implementation; the Python checker derives shapes. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Scene, SceneObject } from "../shared/scene";
import { writeIfc, writeIfcScheduleMap } from "../worker/services/export/ifc";
import { ifcVoidScene, voidExpectations } from "../tests/fixtures/exports/ifc-voids";
import { writeSchedule } from "../worker/services/export/contributors";
const object = (id: string, patch: Partial<SceneObject> = {}): SceneObject => ({
  id,
  name: id,
  parentId: null,
  group: "props",
  role: "prop",
  kind: "box",
  params: {},
  position: { x: 0, y: 1, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  size: { width: 1, depth: 1, height: 1 },
  status: "draft",
  provenance: "exact",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
  ...patch,
});
export const ifcGeometryScene: Scene = {
  id: "ifc-parametric-corpus",
  projectId: "p",
  title: "Nominal parametric IFC corpus",
  revision: 1,
  discipline: "architecture",
  bounds: { width: 10_000, depth: 10_000, height: 10_000 },
  settings: {
    "parts-materials": {
      locked: false,
      materials: [
        {
          id: "oak",
          name: "Owner oak 🌳 / " + "木".repeat(300),
          color: "#ab9876",
          roughness: 0.7,
          metalness: 0,
        },
        {
          id: "steel",
          name: "Owner steel",
          color: "#8899aa",
          roughness: 0.2,
          metalness: 1,
        },
        {
          id: "independent-oak",
          name: "Owner oak 🌳 / " + "木".repeat(300),
          color: "#ab9876",
          roughness: 0.7,
          metalness: 0,
        },
      ],
    },
  },
  objects: [
    object("assembly", {
      kind: "volume",
      group: "set",
      position: { x: 0, y: 0.5, z: 0 },
      size: { width: 10, depth: 10, height: 1 },
      rotation: { x: 17, y: 32, z: -11 },
    }),
    object("box", {
      name: "Owner chair",
      parentId: "assembly",
      position: { x: -5, y: 2, z: 1 },
      size: { width: 1.5, depth: 0.75, height: 0.3 },
      rotation: { x: 17, y: 33, z: -9 },
      material: "oak",
    }),
    object("ramp", {
      kind: "ramp",
      parentId: "assembly",
      position: { x: -3, y: 1, z: 2 },
      size: { width: 2, depth: 3, height: 1 },
      rotation: { x: 12, y: 23, z: -8 },
      material: "oak",
    }),
    object("stair", {
      kind: "stair",
      parentId: "ramp",
      params: { riser: 0.2, going: 0.3 },
      position: { x: 2, y: 1.5, z: 3 },
      size: { width: 1.8, depth: 2.5, height: 1.4 },
      rotation: { x: 14, y: -31, z: 19 },
      material: "steel",
    }),
    object("stepped", {
      kind: "stepped_platform",
      parentId: "stair",
      params: { steps: 3, treadDepth: 0.4, riserHeight: 0.2, thickness: 0.018 },
      position: { x: 3, y: 1, z: -2 },
      size: { width: 2, depth: 2, height: 1 },
      rotation: { x: 0, y: 8, z: 0 },
      material: "steel",
    }),
    object("generated", {
      kind: "ramp",
      asset: "users/fixture/original.glb",
      provenance: "visual only",
      position: { x: 6, y: 1, z: 0 },
      material: "oak",
    }),
    object("figure", {
      kind: "figure",
      position: { x: -6, y: 1, z: 3 },
      size: { width: 0.4, depth: 0.4, height: 1.75 },
    }),
    object("wall", {
      kind: "wall",
      group: "set",
      parentId: "assembly",
      position: { x: 0, y: 2, z: -5 },
      size: { width: 4, depth: 0.2, height: 3 },
      material: "steel",
    }),
    object("window", {
      kind: "opening",
      params: { type: "window" },
      parentId: "wall",
      position: { x: 0, y: 2, z: -5 },
      size: { width: 1, depth: 0.2, height: 1 },
    }),
    object("micro", {
      position: { x: -1, y: 1, z: 0 },
      size: { width: 0.002, depth: 0.003, height: 0.000001 },
      material: "independent-oak",
    }),
    object("large", {
      position: { x: 4000, y: 1500, z: 3000 },
      size: { width: 1000, depth: 2000, height: 3000 },
      material: "Legacy owner finish",
    }),
    object("hidden", { visible: false, position: { x: -8, y: 1, z: 0 } }),
    object("visible-child", {
      parentId: "hidden",
      position: { x: -8, y: 2, z: 0 },
    }),
  ],
};
/** Default BIM file with real wall voids (#566), its scene and the hand-written expectation. */
export function writeIfcVoidFixtures(directory: string) {
  mkdirSync(directory, { recursive: true });
  const scene = ifcVoidScene();
  writeFileSync(join(directory, "voids.ifc"), writeIfc(scene, "2026-12-08T00:00:00Z", undefined, 2));
  writeFileSync(join(directory, "scene.json"), JSON.stringify(scene, null, 2));
  writeFileSync(join(directory, "expected.json"), JSON.stringify(voidExpectations, null, 2));
}
export function writeIfcGeometryFixtures(directory: string) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "parametric.ifc"),
    writeIfc(ifcGeometryScene, "2026-12-08T00:00:00Z"),
  );
  writeFileSync(
    join(directory, "reordered.ifc"),
    writeIfc(
      {
        ...ifcGeometryScene,
        revision: 2,
        objects: [...ifcGeometryScene.objects].reverse(),
      },
      "2026-12-08T00:00:00Z",
    ),
  );
  writeFileSync(
    join(directory, "source.json"),
    JSON.stringify(ifcGeometryScene, null, 2),
  );
  writeFileSync(
    join(directory, "schedule.csv"),
    writeSchedule(ifcGeometryScene),
  );
  writeFileSync(
    join(directory, "schedule-map.json"),
    writeIfcScheduleMap(ifcGeometryScene),
  );
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  if (!process.argv[2]) throw new Error("Provide a fixture output directory");
  writeIfcGeometryFixtures(process.argv[2]);
}
