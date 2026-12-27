/**
 * Previs USD layers (#20) on the shared USD writer (shared/export/usd.ts,
 * #15): centimetres (metersPerUnit 0.01), Y up. scene.usda is the root layer
 * and sublayers layout.usda (every drawn box at its measured size),
 * assets.usda (one prim per generated object pointing at its stored GLB under
 * models/, visual only), lights.usda (stage fixtures as spot lights) and the
 * shared cameras.usda. Each layer states its own provenance mark in
 * customLayerData; the manifest's fidelity for the file is the same mark.
 */
import { equipmentText } from "../../../shared/equipment/record";
import { surfaceMaterial, linearColor } from "../../../shared/materials";
import type { Scene, SceneObject } from "../../../shared/scene";
import { usdaStage, cameraPrim, uniqueNames, type UsdPrim } from "../../../shared/export/usd";
import { provenanceMark, type Mark } from "../../../shared/export/drawing";
import type { FixtureParams } from "../../../shared/lens/stage/schema";
import { fixtureOnBar } from "../../../shared/lens/stage/sightlines";
import { openingCuts, type WallCut } from "../../../shared/lens/games/doorways";
import { cutWallFaces, drawnObjects } from "./geometry";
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
  ...(equipmentText(o) ? [{ decl: "custom string scenographist:equipment", value: equipmentText(o)! }] : []),
];

/** A cable is a place with its settings and nothing drawn. */
const cablePrims = (scene: Scene): UsdPrim[] => scene.objects.filter((o) => o.kind === "cable" && o.visible).map((o) => ({
  type: "Xform", name: primName(o), attributes: [...ids(o), translate(o), { decl: "uniform token[] xformOpOrder", value: { raw: '["xformOp:translate"]' } }],
}));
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
export function previsLayers(scene: Scene, look = false): string[] {
  return [
    ...(cameraObjects(scene).length ? ["cameras.usda"] : []),
    ...(lightObjects(scene).length ? ["lights.usda"] : []),
    ...(assetObjects(scene).length ? ["assets.usda"] : []),
    "layout.usda",
    ...(look ? ["looks.usda"] : []),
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

export function writeRootUsda(scene: Scene, look = false): string {
  const text = usdaStage({
    defaultPrim: "Scene",
    doc: `${scene.title} — Scenographist previs export, revision ${scene.revision}`,
    customLayerData: {
      scenographistScene: scene.id,
      scenographistProvenance: layerMarks.root(scene),
      ...(look ? { scenographistUsdProfile: "look-v1", scenographistDisplayTransform: "unverified" } : {}),
    },
    prims: [{ type: "Xform", name: "Scene" }],
  });
  // The shared writer has no subLayers option; add them to its layer metadata.
  const subLayers = previsLayers(scene, look).map((l) => `        @./${l}@`).join(",\n");
  return text.replace('    upAxis = "Y"', `    upAxis = "Y"\n    subLayers = [\n${subLayers}\n    ]`);
}

function stablePrimNames(stems: string[], prefix: string) {
  const names = new Map<string, string>(), used = new Set<string>();
  for (const id of [...stems].sort()) {
    const stem = prefix + id.replace(/[^A-Za-z0-9_]/g, "_");
    let name = stem, n = 1;
    while (used.has(name)) name = `${stem}_${++n}`;
    used.add(name);
    names.set(id, name);
  }
  return names;
}

function layoutLooks(scene: Scene) {
  const entries = new Map(layoutObjects(scene).flatMap(o => {
    const material = surfaceMaterial(scene, o);
    return material ? [[material.id, material] as const] : [];
  }));
  return { entries, names: stablePrimNames(Array.from(entries.keys()), "material_") };
}

export function writeLooksUsda(scene: Scene): string {
  const { entries, names } = layoutLooks(scene);
  const prims = Array.from(names, ([id, name]): UsdPrim => {
    const material = entries.get(id)!;
    return {
      type: "Material", name, attributes: [
        { decl: "custom string scenographist:materialId", value: id },
        { decl: "custom string scenographist:materialName", value: material.name },
        { decl: "token outputs:surface.connect", value: { raw: `</Scene/Looks/${name}/Surface.outputs:surface>` } },
      ], children: [{
        type: "Shader", name: "Surface", attributes: [
          { decl: "uniform token info:id", value: "UsdPreviewSurface" },
          { decl: "color3f inputs:diffuseColor", value: linearColor(material.color) },
          { decl: "float inputs:roughness", value: material.roughness },
          { decl: "float inputs:metallic", value: material.metalness },
          { decl: "token outputs:surface" },
        ],
      }],
    };
  });
  return stage(scene, "Preview surface palette, linear RGB and authored PBR factors", layerMarks.layout(scene), prims, "Looks");
}

/** A cut wall as a closed mesh in the unit cube's frame, so its scale is still the wall's size. */
function wallMesh(cut: WallCut) {
  const faces = cutWallFaces(cut), points: number[][] = [], index = new Map<string, number>();
  const at = (p: number[]) => {
    const key = p.join();
    if (!index.has(key)) index.set(key, points.push(p) - 1);
    return index.get(key)!;
  };
  const indices = faces.flatMap((f) => f.corners.map(at));
  const list = (values: number[][]) => `[${values.map((p) => `(${p.map((n) => Number(n.toPrecision(9))).join(", ")})`).join(", ")}]`;
  const edge = (pick: (a: number, b: number) => number) => [0, 1, 2].map((i) => points.reduce((m, p) => pick(m, p[i]), points[0][i]));
  return [
    { decl: "float3[] extent", value: { raw: list([edge(Math.min), edge(Math.max)]) } },
    { decl: "int[] faceVertexCounts", value: { raw: `[${faces.map((f) => f.corners.length).join(", ")}]` } },
    { decl: "int[] faceVertexIndices", value: { raw: `[${indices.join(", ")}]` } },
    { decl: "point3f[] points", value: { raw: list(points) } },
    { decl: "uniform token subdivisionScheme", value: "none" },
  ];
}

/** With `cut`, a wall is a mesh with its openings cut out, and such an opening is a place and size with nothing drawn. */
export function writeLayoutUsda(scene: Scene, look = false, cut = false): string {
  const cuts = cut ? openingCuts(scene.objects) : null;
  const objects = layoutObjects(scene);
  const names = look ? stablePrimNames(objects.map(o => o.id), "object_") : null;
  const materialNames = look ? layoutLooks(scene).names : null;
  const prims = new Map(objects.map((o): [string, UsdPrim] => {
    const material = surfaceMaterial(scene, o);
    const wall = cuts?.walls.get(o.id), opens = cuts?.doors.get(o.id);
    const binding = opens === undefined && material && materialNames?.get(material.id);
    return [o.id, {
      type: opens !== undefined ? "Xform" : wall ? "Mesh" : "Cube",
      name: names?.get(o.id) ?? primName(o),
      ...(binding ? { metadata: { "prepend apiSchemas": '["MaterialBindingAPI"]' } } : {}),
      attributes: [
        ...ids(o),
        ...(look ? [{ decl: "custom string scenographist:parentId", value: o.parentId ?? "" }] : []),
        { decl: "string scenographist:materialId", value: material?.id ?? "" },
        { decl: "string scenographist:materialName", value: material?.name ?? "" },
        ...(binding ? [{ decl: "rel material:binding", value: { raw: `</Scene/Looks/${binding}>` } }] : []),
        ...(opens !== undefined ? [{ decl: "custom string scenographist:opensWall", value: opens }] : wall ? wallMesh(wall) : [{ decl: "double size", value: 1 }]),
        translate(o),
        rotate(o),
        { decl: "float3 xformOp:scale", value: [o.size.width * CM, o.size.height * CM, o.size.depth * CM] },
        { decl: "uniform token[] xformOpOrder", value: { raw: '["xformOp:translate", "xformOp:rotateXYZ", "xformOp:scale"]' } },
        ...(opens !== undefined ? [] : [{
          decl: "color3f[] primvars:displayColor",
          value: { raw: material ? `[(${linearColor(material.color).join(", ")})]` : o.provenance === "exact" ? "[(0.44, 0.47, 0.46)]" : "[(0.6, 0.6, 0.6)]" },
        }]),
      ],
    }];
  }));

  if (!names) return stage(scene, `Layout layer: every object as a box at its measured size${cuts?.walls.size ? ", walls cut by their openings" : ""}`, layerMarks.layout(scene), [...Array.from(prims.values()), ...cablePrims(scene)], "Layout");
  const roots: string[] = [], children = new Map<string, string[]>();
  for (const o of objects) {
    if (o.parentId === null || !prims.has(o.parentId)) { roots.push(o.id); continue; }
    const list = children.get(o.parentId) ?? [];
    list.push(o.id);
    children.set(o.parentId, list);
  }
  function grouped(id: string): UsdPrim {
    const own = prims.get(id)!;
    const members = children.get(id);
    if (!members?.length) return own;
    // SceneObject translations are world-space. The identity parent does not apply the box scale to descendants.
    return { type: "Xform", name: `group_${own.name}`,
      attributes: [{ decl: "custom string scenographist:groupFor", value: id }],
      children: [own, ...members.map(grouped)] };
  }
  return stage(scene, "Layout boxes with authored hierarchy and palette preview", layerMarks.layout(scene), [...roots.map(grouped), ...cablePrims(scene)], "Layout");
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

export function writeLightsUsda(scene: Scene, look = false): string {
  const bars = new Map(scene.objects.filter((o) => o.kind === "lighting_position").map((o) => [o.id, o]));
  const names = look ? stablePrimNames(lightObjects(scene).map(o => o.id), "fixture_") : null;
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
        name: names?.get(o.id) ?? primName(o),
        metadata: { "prepend apiSchemas": '["ShapingAPI"]' },
        attributes: [
          ...ids(o),
          { decl: "string scenographist:fixtureType", value: p.type },
          { decl: "int scenographist:channel", value: p.channel },
          { decl: "color3f inputs:color", value: look ? linearColor(p.colour) : linear(p.colour) },
          ...(look ? [{ decl: "custom string scenographist:photometry", value: "preview_approximation" }] : []),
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
