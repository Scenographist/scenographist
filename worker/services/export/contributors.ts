/**
 * Built-in file contributors (#20) plus contributors registered by other
 * issues. Import this module once wherever packages are planned or written.
 */
import type { Scene } from "../../../shared/scene";
import { registerFileContributor, type PlannedFile, type ExportContext, type PackKind } from "./registry";
import { drawnObjects, fidelityOf } from "./geometry";
import { writeLayoutGlb } from "./glb";
import { writeAssetsUsda, writeLayoutUsda, writeRootUsda } from "./usda";
import { writeIfc } from "./ifc";
import { writeDxf } from "./dxf";
import { csvRows } from "./csv";
import "../buildsheet/register";

const size = (body: Uint8Array | string) =>
  typeof body === "string" ? new TextEncoder().encode(body).length : body.byteLength;

/** A contributor whose files are pure functions of the scene. */
function pure(
  id: string,
  packs: PackKind[],
  files: { path: string; write: (scene: Scene, extra: unknown) => Uint8Array | string; fidelity?: (scene: Scene) => PlannedFile["fidelity"] }[],
  load?: (ctx: ExportContext) => Promise<unknown>,
) {
  registerFileContributor({
    id,
    packs,
    load,
    plan: (scene, extra) =>
      files.map((f) => ({
        path: f.path,
        writer: id,
        estimatedBytes: size(f.write(scene, extra)),
        fidelity: (f.fidelity ?? ((s: Scene) => fidelityOf(drawnObjects(s))))(scene),
      })),
    write: async (path, scene, extra) => {
      const file = files.find((f) => f.path === path);
      if (!file) throw new Error(`${id} does not write ${path}`);
      return file.write(scene, extra);
    },
  });
}

// IFC carries a timestamp; plan and write use the same fixed-width form so the
// planned size equals the written size.
const fixedTime = "2000-01-01T00:00:00.000Z";

pure("usd-previs", ["previs"], [
  { path: "previs/scene.usda", write: writeRootUsda },
  { path: "previs/layout.usda", write: writeLayoutUsda },
  {
    path: "previs/assets.usda",
    write: writeAssetsUsda,
    fidelity: (s) => (drawnObjects(s).some((o) => o.asset) ? "visual_only" : "exact"),
  },
]);
pure("dxf-stage", ["stage"], [{ path: "stage/layout.dxf", write: writeDxf }]);
pure("dxf-bim", ["bim"], [{ path: "bim/scene.dxf", write: writeDxf }]);
pure("ifc", ["bim"], [{ path: "bim/scene.ifc", write: (s) => writeIfc(s, fixedTime) }]);
pure("glb-engine", ["engine"], [{ path: "engine/scene.glb", write: writeLayoutGlb }]);

export const SCHEDULE_HEADER = [
  "group", "kind", "id", "name", "status", "provenance",
  "width_m", "depth_m", "height_m", "x_m", "y_m", "z_m", "material",
];
export function writeSchedule(scene: Scene): string {
  const objects = [...drawnObjects(scene)].sort(
    (a, b) => a.group.localeCompare(b.group) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name),
  );
  return csvRows([
    SCHEDULE_HEADER,
    ...objects.map((o) => [
      o.group, o.kind, o.id, o.name, o.status, o.provenance,
      o.size.width, o.size.depth, o.size.height, o.position.x, o.position.y, o.position.z,
      o.material ?? "",
    ]),
  ]);
}
pure("schedule", ["bim"], [{ path: "bim/schedule.csv", write: writeSchedule }]);

export const ENGINE_TARGETS = ["ue5", "unity6", "godot4"] as const;
export type EngineTarget = (typeof ENGINE_TARGETS)[number];
const ENGINE_NOTES: Record<EngineTarget, string> = {
  ue5: "Unreal Engine 5: import engine/scene.glb with the Interchange glTF importer; it converts metres to centimetres and Y up to Z up.",
  unity6: "Unity 6: import engine/scene.glb with glTFast; Unity is Y up and left handed, the importer flips Z.",
  godot4: "Godot 4: import engine/scene.glb directly; Godot is Y up, right handed, metres.",
};
pure(
  "engine-manifest",
  ["engine"],
  [
    {
      path: "engine/manifest.json",
      write: (scene, extra) => {
        const target = (extra as { target: EngineTarget }).target;
        const objects = drawnObjects(scene);
        return JSON.stringify(
          {
            generator: "Scenographist handoff export",
            scene: { id: scene.id, title: scene.title, revision: scene.revision },
            engine: target,
            note: ENGINE_NOTES[target],
            units: "metres",
            upAxis: "Y",
            handedness: "right",
            layout: "engine/scene.glb",
            objects: objects.map((o) => ({
              id: o.id,
              name: o.name,
              kind: o.kind,
              group: o.group,
              status: o.status,
              fidelity: o.provenance === "exact" ? "exact" : "visual_only",
              position_m: o.position,
              size_m: o.size,
              rotation_deg: o.rotation,
              mesh: o.asset ? `models/${o.id}.glb` : null,
              // Filled by the Games lens (#17); empty until then.
              lods: [],
              collision: null,
            })),
          },
          null,
          2,
        );
      },
    },
  ],
  async (ctx) => ({
    target: ENGINE_TARGETS.includes(ctx.options?.target as EngineTarget)
      ? (ctx.options!.target as EngineTarget)
      : "godot4",
  }),
);

/**
 * Generated meshes: each object's stored GLB copied as its own file, always
 * visual only. Read one mesh at a time. Variants in output_keys (FBX, USDZ)
 * are read once dress (#9) stores them; today object.asset is the GLB.
 */
registerFileContributor({
  id: "models",
  packs: ["previs", "engine"],
  async load(ctx) {
    const sizes: Record<string, number> = {};
    const snapshot = ctx.scene ?? null;
    if (!snapshot) return { sizes };
    for (const o of drawnObjects(snapshot)) {
      if (!o.asset || !o.asset.startsWith(`users/${ctx.userId}/`)) continue;
      const head = await ctx.env.BUCKET.head(o.asset);
      if (head) sizes[o.id] = head.size;
    }
    return { sizes };
  },
  plan(scene, extra) {
    const { sizes } = extra as { sizes: Record<string, number> };
    return drawnObjects(scene)
      .filter((o) => o.asset && sizes[o.id] !== undefined)
      .map((o) => ({
        path: `models/${o.id}.glb`,
        writer: "models",
        estimatedBytes: sizes[o.id],
        fidelity: "visual_only" as const,
      }));
  },
  async write(path, scene, _extra, ctx) {
    const id = path.replace(/^models\//, "").replace(/\.glb$/, "");
    const o = scene.objects.find((x) => x.id === id);
    if (!o?.asset || !o.asset.startsWith(`users/${ctx.userId}/`))
      throw new Error(`No stored mesh for ${id}`);
    const object = await ctx.env.BUCKET.get(o.asset);
    if (!object) throw new Error(`The stored mesh for ${o.name} is missing`);
    return new Uint8Array(await object.arrayBuffer());
  },
});
