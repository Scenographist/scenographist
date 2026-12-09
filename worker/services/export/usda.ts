/**
 * Previs USD layers (#20) on the shared USD writer (shared/export/usd.ts,
 * #15): centimetres (metersPerUnit 0.01), Y up. scene.usda is the root layer
 * and sublayers layout.usda (every drawn box at its measured size),
 * assets.usda (one prim per generated object pointing at its stored GLB under
 * models/, visual only), lights.usda (stage fixtures as spot lights) and the
 * shared cameras.usda. Each layer states its own provenance mark in
 * customLayerData; the manifest's fidelity for the file is the same mark.
 */
import { surfaceMaterial, linearColor } from "../../../shared/materials";
import type { Scene, SceneObject } from "../../../shared/scene";
import { usdaStage, cameraPrim, uniqueNames, type UsdPrim } from "../../../shared/export/usd";
import { provenanceMark, type Mark } from "../../../shared/export/drawing";
import type { FixtureParams } from "../../../shared/lens/stage/schema";
import { fixtureOnBar } from "../../../shared/lens/stage/sightlines";
import { drawnObjects } from "./geometry";
import type { Fidelity } from "./registry";
import { fileStem } from "./paths";

const CM = 100;
/** Kinds drawn in their own layer or not as a box. */
const notBoxes = new Set(["camera", "fixture", "world"]);

export const fidelityOfMark = (mark: Mark): Fidelity => (mark === "exact" ? "exact" : "visual_only");

/** USD prim names: letters, digits and underscores, not starting with a digit. */
export function primName(o: Pick<SceneObject, "id">) {
  const n = o.id.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[0-9]/.test(n) ? `_${n}` : n;
}

const translate = (o: SceneObject) => ({
  decl: "double3 xformOp:translate",
  value: [o.position.x * CM, o.position.y * CM, o.position.z * CM],
});
const rotate = (o: SceneObject) => ({
  decl: "float3 xformOp:rotateXYZ",
  value: [o.rotation.x, o.rotation.y, o.rotation.z],
});
const ids = (o: SceneObject) => [
  { decl: "string scenographist:id", value: o.id },
  { decl: "string scenographist:name", value: o.name },
  { decl: "string scenographist:provenance", value: o.provenance },
  { decl: "string scenographist:status", value: o.status },
];

export const layoutObjects = (scene: Scene) => drawnObjects(scene).filter((o) => !notBoxes.has(o.kind));
export const assetObjects = (scene: Scene) => drawnObjects(scene).filter((o) => o.asset && o.kind !== "world");
export const lightObjects = (scene: Scene) => drawnObjects(scene).filter((o) => o.kind === "fixture");
export const cameraObjects = (scene: Scene) => scene.objects.filter((o) => o.kind === "camera");

/** Marks each layer states, in the same form as the file. */
export const layerMarks = {
  layout: (scene: Scene) => provenanceMark(layoutObjects(scene)),
  assets: (_scene: Scene): Mark => "visual only",
  lights: (scene: Scene) => provenanceMark(lightObjects(scene)),
  // camerasUsda states the mark of every visible object.
  cameras: (scene: Scene) => provenanceMark(scene.objects.filter((o) => o.visible)),
  root: (scene: Scene) => provenanceMark(drawnObjects(scene)),
};

/** Sublayers present for this scene, strongest first. */
export function previsLayers(scene: Scene): string[] {
  return [
    ...(cameraObjects(scene).length ? ["cameras.usda"] : []),
    ...(lightObjects(scene).length ? ["lights.usda"] : []),
    ...(assetObjects(scene).length ? ["assets.usda"] : []),
    "layout.usda",
  ];
}

function stage(scene: Scene, doc: string, mark: Mark, children: UsdPrim[], scope: string) {
  return usdaStage({
    defaultPrim: "Scene",
    doc,
    customLayerData: { scenographistScene: scene.id, scenographistProvenance: mark },
    prims: [{ type: "Xform", name: "Scene", children: [{ type: "Scope", name: scope, children }] }],
  });
}

export function writeRootUsda(scene: Scene): string {
  const text = usdaStage({
    defaultPrim: "Scene",
    doc: `${scene.title} — Scenographist previs export, revision ${scene.revision}`,
    customLayerData: {
      scenographistScene: scene.id,
      scenographistProvenance: layerMarks.root(scene),
    },
    prims: [{ type: "Xform", name: "Scene" }],
  });
  // The shared writer has no subLayers option; add them to its layer metadata.
  const subLayers = previsLayers(scene).map((l) => `        @./${l}@`).join(",\n");
  return text.replace('    upAxis = "Y"', `    upAxis = "Y"\n    subLayers = [\n${subLayers}\n    ]`);
}

export function writeLayoutUsda(scene: Scene): string {
  return stage(
    scene,
    "Layout layer: every object as a box at its measured size",
    layerMarks.layout(scene),
    layoutObjects(scene).map((o) => ({
      type: "Cube",
      name: primName(o),
      attributes: [
        ...ids(o),
        { decl: "string scenographist:materialId", value: surfaceMaterial(scene,o)?.id ?? "" },
        { decl: "string scenographist:materialName", value: surfaceMaterial(scene,o)?.name ?? "" },
        { decl: "double size", value: 1 },
        translate(o),
        rotate(o),
        { decl: "float3 xformOp:scale", value: [o.size.width * CM, o.size.height * CM, o.size.depth * CM] },
        { decl: "uniform token[] xformOpOrder", value: { raw: '["xformOp:translate", "xformOp:rotateXYZ", "xformOp:scale"]' } },
        {
          decl: "color3f[] primvars:displayColor",
          value: { raw: surfaceMaterial(scene,o) ? `[(${linearColor(surfaceMaterial(scene,o)!.color).join(", ")})]` : o.provenance === "exact" ? "[(0.44, 0.47, 0.46)]" : "[(0.6, 0.6, 0.6)]" },
        },
      ],
    })),
    "Layout",
  );
}

export function writeAssetsUsda(scene: Scene): string {
  return stage(
    scene,
    "Assets layer: generated meshes (visual only), stored as GLB under models/",
    layerMarks.assets(scene),
    assetObjects(scene).map((o) => ({
      type: "Xform",
      name: primName(o),
      attributes: [
        ...ids(o),
        { decl: "asset scenographist:sourceMesh", value: { raw: `@../models/${fileStem(o.id)}.glb@` } },
        translate(o),
        rotate(o),
        { decl: "uniform token[] xformOpOrder", value: { raw: '["xformOp:translate", "xformOp:rotateXYZ"]' } },
      ],
    })),
    "Assets",
  );
}

const linear = (hex: string) =>
  [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return Number((c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).toFixed(4));
  });
/** USD lights shine down their local -Z; aim it at the fixture's focus. */
function aim(at: SceneObject["position"], focus: FixtureParams["focus"]) {
  const d = { x: focus.x - at.x, y: focus.y - at.y, z: focus.z - at.z };
  const len = Math.hypot(d.x, d.y, d.z) || 1;
  const pitch = (Math.asin(Math.max(-1, Math.min(1, d.y / len))) * 180) / Math.PI;
  const yaw = (Math.atan2(-d.x, -d.z) * 180) / Math.PI;
  return [Number(pitch.toFixed(4)), Number(yaw.toFixed(4)), 0];
}

export function writeLightsUsda(scene: Scene): string {
  const bars = new Map(scene.objects.filter((o) => o.kind === "lighting_position").map((o) => [o.id, o]));
  return stage(
    scene,
    "Lights layer: stage fixtures as spot lights aimed at their focus points",
    layerMarks.lights(scene),
    lightObjects(scene).map((o) => {
      const p = o.params as FixtureParams;
      // Hung on a bar: placed along it, as the plan and MVR place it.
      const bar = p.positionId ? bars.get(p.positionId) : undefined;
      const at = bar ? fixtureOnBar(bar, p.offset) : o.position;
      return {
        type: "SphereLight",
        name: primName(o),
        metadata: { "prepend apiSchemas": '["ShapingAPI"]' },
        attributes: [
          ...ids(o),
          { decl: "string scenographist:fixtureType", value: p.type },
          { decl: "int scenographist:channel", value: p.channel },
          { decl: "color3f inputs:color", value: linear(p.colour) },
          { decl: "float inputs:intensity", value: 1000 },
          { decl: "float inputs:radius", value: 5 },
          { decl: "float inputs:shaping:cone:angle", value: p.beamAngle / 2 },
          { decl: "float inputs:shaping:cone:softness", value: p.type === "profile" ? 0.05 : 0.4 },
          { decl: "double3 xformOp:translate", value: [at.x * CM, at.y * CM, at.z * CM] },
          { decl: "float3 xformOp:rotateXYZ", value: aim(at, p.focus) },
          { decl: "uniform token[] xformOpOrder", value: { raw: '["xformOp:translate", "xformOp:rotateXYZ"]' } },
        ],
      };
    }),
    "Lights",
  );
}

/**
 * Cameras layer of the previs package. Unlike the Film lens's standalone
 * cameras file (camerasUsda, /Cameras), the cameras sit under /Scene with the
 * other layers, so a stage that references the root's default prim keeps them.
 */
export const writeCamerasUsda = (scene: Scene) =>
  stage(scene, `${scene.title} — cameras`, layerMarks.cameras(scene), uniqueNames(cameraObjects(scene).map(cameraPrim)), "Cameras");
