import { cableScheduleCsv } from '../../../shared/equipment/cable-schedule';
import { isOwnerSceneMedia } from "../../lib/scene-media-access";
/**
 * Built-in file contributors (#20) plus contributors registered by other
 * issues. Import this module once wherever packages are planned or written.
 */
import { effectiveMaterialKey } from "../../../shared/scene";
import {experienceOf} from '../../../shared/lens/experience/saved';
import { analyzeExperience } from '../../../shared/lens/experience/analysis';
import { powerAvScheduleCsv, relevantDevices } from '../../../shared/lens/experience/power-av';
import { AV_COMPARISON_KEY, AV_KEY, avOf, resolveAvInput } from '../../../shared/lens/experience/av-scene';
import { graphicsScheduleCsv, sourceText, standDrawingPdf, standObjects, visitorRouteCsv, type PackSource } from '../../../shared/lens/experience/packs';
import { hasShots, SHOT_CSV, SHOT_WRITER, writeShotCsv } from "../../../shared/export/shot-list-csv";
import { TIMING_WRITER, timingPaths, writeTimingFile, type TimingSource } from "../../../shared/export/timing-files";
import { openingScheduleCsv } from '../../../shared/lens/arch/openings';
import { fixtureIntent, materialIntent, textureTransfers } from "../../../shared/export/appearance-intent";
import { materialManifest } from "../../../shared/materials";
import type { Scene, SceneObject } from "../../../shared/scene";
import { registerFileContributor, type PlannedFile, type ExportContext, type PackKind, type Fidelity } from "./registry";
import { drawnObjects, fidelityOf } from "./geometry";
import { writeLayoutGlb } from "./glb";
import { closedWindows, doorCuts, openingCuts } from "../../../shared/lens/games/doorways";
import { ENGINE_TARGETS, engineProfile, visualNames, type EngineTarget } from "./engine-profile";
import { fileStem } from "./paths";
import {
  assetObjects,
  cameraObjects,
  fidelityOfMark,
  layerMarks,
  lightObjects,
  writeAssetsUsda,
  writeCamerasUsda,
  writeLayoutUsda,
  writeLightsUsda,
  writeLooksUsda,
  writeRootUsda,
} from "./usda";
import { writeIfc, writeIfcScheduleMap } from "./ifc";
import { cutsOpenings, ifcBodies, type IfcOptions } from "./ifc-site";
import { ifcFidelity } from './ifc-geometry';
import { writeDxf } from "./dxf";
import { collisionFidelity, cutsDoors, cutsWindows, exportColliders, nodeNames, writeCollisionGlb } from "./collision";
import { provenanceMark } from "../../../shared/export/drawing";
import { archPlanPdf, filmPlanPdf, shotListPdf, stagePlanPdf, stageSectionPdf } from "../../../shared/export/plans";
import { mvrPatchCsv, rigMvr, type MvrHierarchy } from "../../../shared/export/mvr";
import { filmSettings } from "../../../shared/lens/film/schema";
import { shotBoard } from "../../../shared/lens/film/shot-board";
import { sectionCut } from "../../../shared/lens/arch/plan";
import { gamesSettings, verifiedLodKeys } from "../../../shared/lens/games/schema";
import { scheduleCsv, scheduleRows } from "../../../shared/lens/arch/schedule";
import type { WorldParams } from "../../../shared/world";
import "../buildsheet/register";
import { drawingOptions, packOptions } from "./options";

const size = (body: Uint8Array | string) =>
  typeof body === "string" ? new TextEncoder().encode(body).length : body.byteLength;

type FileSpec = {
  path: string;
  /** Planned only when this holds for the scene (default: always). */
  when?: (scene: Scene, extra: unknown) => boolean;
  write: (scene: Scene, extra: unknown) => Uint8Array | string;
  /** Planned size when write is not deterministic (default: write and measure). */
  size?: (scene: Scene, extra: unknown) => number;
  fidelity?: (scene: Scene, extra?: unknown) => Fidelity;
};

/** A contributor whose files are pure functions of the scene. */
function pure(id: string, packs: PackKind[], files: FileSpec[], load?: (ctx: ExportContext) => Promise<unknown>) {
  registerFileContributor({
    id,
    packs,
    load,
    plan: (scene, extra) =>
      files
        .filter((f) => !f.when || f.when(scene, extra))
        .map((f) => ({
          path: f.path,
          writer: id,
          estimatedBytes: f.size ? f.size(scene, extra) : size(f.write(scene, extra)),
          fidelity: (f.fidelity ?? ((s: Scene) => fidelityOf(drawnObjects(s))))(scene, extra),
        })),
    write: async (path, scene, extra) => {
      const file = files.find((f) => f.path === path);
      if (!file) throw new Error(`${id} does not write ${path}`);
      return file.write(scene, extra);
    },
  });
}

type AsyncSpec = {
  path: string;
  when?: (scene: Scene) => boolean;
  /** options are the package's options (plan scale and paper, #160); day is the one its sheets show. */
  write: (scene: Scene, options?: Record<string, unknown>, day?: string) => Promise<Uint8Array>;
  fidelity: (scene: Scene) => Fidelity;
};
/**
 * A contributor whose files are async pure functions of the scene (the shared
 * PDF writer is async). load writes each file once to size it; plan falls
 * back to an estimate when called without loaded extras.
 */
function pureAsync(id: string, packs: PackKind[], files: AsyncSpec[], estimate = 8192) {
  registerFileContributor({
    id,
    packs,
    async load(ctx) {
      const sizes: Record<string, number> = {};
      if (!ctx.scene) return { sizes };
      for (const f of files)
        if (!f.when || f.when(ctx.scene)) sizes[f.path] = (await f.write(ctx.scene, ctx.options, ctx.day)).byteLength;
      return { sizes };
    },
    plan: (scene, extra) =>
      files
        .filter((f) => !f.when || f.when(scene))
        .map((f) => ({
          path: f.path,
          writer: id,
          estimatedBytes: (extra as { sizes?: Record<string, number> } | undefined)?.sizes?.[f.path] ?? estimate,
          fidelity: f.fidelity(scene),
        })),
    write: async (path, scene, _extra, ctx) => {
      const file = files.find((f) => f.path === path);
      if (!file) throw new Error(`${id} does not write ${path}`);
      return file.write(scene, ctx.options, ctx.day);
    },
  });
}

const owned = (ctx: ExportContext, key: string | null | undefined): key is string =>
  isOwnerSceneMedia(ctx.userId, key);

/**
 * A contributor that copies stored R2 objects. sources lists, per scene,
 * each package path with the key it is copied from; load heads each key once
 * so plan can list only files that exist, at their stored size.
 */
function copies(
  id: string,
  packs: PackKind[],
  sources: (scene: Scene, ctx: ExportContext) => Promise<{ path: string; key: string; label: string }[]>,
  fidelity: Fidelity = "visual_only",
) {
  registerFileContributor({
    id,
    packs,
    async load(ctx) {
      const files: { path: string; key: string; label: string; size: number }[] = [];
      if (!ctx.scene) return { files };
      for (const s of await sources(ctx.scene, ctx)) {
        if (!owned(ctx, s.key)) continue;
        const head = await ctx.env.BUCKET.head(s.key);
        if (head) files.push({ ...s, size: head.size });
      }
      return { files };
    },
    plan(_scene, extra) {
      const files = (extra as { files?: { path: string; size: number }[] } | undefined)?.files ?? [];
      return files.map((f) => ({ path: f.path, writer: id, estimatedBytes: f.size, fidelity }));
    },
    async write(path, scene, extra, ctx) {
      // Re-resolve from the frozen scene so a write never trusts stale extras.
      const source = (await sources(scene, ctx)).find((s) => s.path === path);
      if (!source || !owned(ctx, source.key)) throw new Error(`No stored file for ${path}`);
      const object = await ctx.env.BUCKET.get(source.key);
      if (!object) throw new Error(`The stored ${source.label} is missing`);
      return new Uint8Array(await object.arrayBuffer());
    },
  });
}

// IFC carries a timestamp; plan and write use the same fixed-width form so the
// planned size equals the written size.
const fixedTime = "2000-01-01T00:00:00.000Z";

// ---- Previs: USD layers on the shared writer (#15), PDFs, world plate ----
/** Packages queued before #543's profile drew every wall whole outside the engine and IFC files. */
const cutsWalls = (options?: Record<string, unknown>) => options?.openingWriterProfile === 1;
const usdLook = (extra: unknown) => (extra as { look?: string } | undefined)?.look === "look-v1";
const loadUsdProfile = async (ctx: ExportContext) => ({ look: packOptions(ctx.options).usdProfile, cut: cutsWalls(ctx.options) });
pure("usd-previs", ["previs"], [
  { path: "previs/scene.usda", write: (scene, extra) => writeRootUsda(scene, usdLook(extra)), fidelity: (s) => fidelityOfMark(layerMarks.root(s)) },
  { path: "previs/layout.usda", write: (scene, extra) => writeLayoutUsda(scene, usdLook(extra), (extra as { cut?: boolean } | undefined)?.cut), fidelity: (s) => fidelityOfMark(layerMarks.layout(s)) },
  { path: "previs/looks.usda", when: (_, extra) => usdLook(extra), write: writeLooksUsda, fidelity: () => "visual_only" },
  {
    path: "previs/assets.usda",
    when: (s) => assetObjects(s).length > 0,
    write: writeAssetsUsda,
    fidelity: () => "visual_only",
  },
], loadUsdProfile);
pure("usd-cameras-lights", ["previs"], [
  {
    path: "previs/cameras.usda",
    when: (s) => cameraObjects(s).length > 0,
    write: writeCamerasUsda,
    fidelity: (s) => fidelityOfMark(layerMarks.cameras(s)),
  },
  {
    path: "previs/lights.usda",
    when: (s) => lightObjects(s).length > 0,
    write: (scene, extra) => writeLightsUsda(scene, usdLook(extra)),
    fidelity: (s) => fidelityOfMark(layerMarks.lights(s)),
  },
], loadUsdProfile);
// The film writers state the mark of every visible object.
const visibleMark = (s: Scene) => fidelityOfMark(provenanceMark(s.objects.filter((o) => o.visible)));
pureAsync("film-shotlist", ["previs"], [
  { path: "previs/shot-board.json", when: s => filmSettings(s).shots.some(shot => shot.continuity !== undefined),
    write: async s => new TextEncoder().encode(JSON.stringify(await shotBoard(s), null, 2)), fidelity: () => "visual_only" },
  {
    path: "previs/shot-list.pdf",
    when: (s) => filmSettings(s).shots.length > 0,
    write: (s, _o, day) => shotListPdf(s, undefined, day),
    fidelity: visibleMark,
  },
]);
pureAsync("film-plan", ["previs"], [
  {
    path: "previs/plan.pdf",
    write: (s, o, day) => {
      const sheet = drawingOptions(o);
      return filmPlanPdf(s, undefined, sheet.scale, sheet.paper, day);
    },
    fidelity: visibleMark,
  },
]);

/** The world object's stored splat, PLY or SPZ only; never converted to glTF. */
export const WORLD_SPLAT_FORMATS = ["ply", "spz"];
const worldSplats = async (scene: Scene) =>
  scene.objects
    .filter((o) => o.visible && o.kind === "world")
    .flatMap((o) => {
      const p = o.params as Partial<WorldParams>;
      const ext = (p.splatFormat ?? p.splatKey?.split(".").pop() ?? "").toLowerCase();
      return p.splatKey && WORLD_SPLAT_FORMATS.includes(ext)
        ? [{ path: `previs/world/${fileStem(o.id)}.${ext}`, key: p.splatKey, label: `world splat for ${o.name}` }]
        : [];
    });
copies("world-splat", ["previs"], worldSplats);

// ---- Stage: 1:50 drawings and MVR from the Stage lens (#16) ----
const centreLine = (s: Scene) => {
  const v = (s.settings.blockout as { centreLine?: unknown } | undefined)?.centreLine;
  return typeof v === "number" ? v : 0;
};
pureAsync("stage-drawings", ["stage"], [
  { path: "stage/ground-plan.pdf", write: (s, o, day) => stagePlanPdf(s, { ...drawingOptions(o), date: day }), fidelity: (s) => fidelityOfMark(provenanceMark(s.objects.filter((o) => o.visible))) },
  {
    path: "stage/section.pdf",
    write: (s, o, day) => stageSectionPdf(s, { ...drawingOptions(o), date: day }),
    // stageSectionPdf states the mark of the objects the centre line cuts.
    fidelity: (s) => {
      const cl = centreLine(s);
      const cut = sectionCut(s.objects, { x: cl, z: -1e4 }, { x: cl, z: 1e4 });
      return fidelityOfMark(provenanceMark(s.objects.filter((o) => cut.pieces.some((p) => p.id === o.id))));
    },
  },
]);
// Fixed UUIDs at plan time give about the size of the random ones written
// (same length; deflate may differ by a few bytes).
let planUuidN = 0;
const planUuid = () => `00000000-0000-4000-8000-${(planUuidN++).toString(16).toUpperCase().padStart(12, "0")}`;
// The rig's structure comes from the package options (#144): load runs with
// them at plan and at write time.
const mvrHierarchy = (extra: unknown) => (extra as { hierarchy?: MvrHierarchy } | undefined)?.hierarchy;
pure(
  "stage-mvr",
  ["stage"],
  [
    { path: "stage/patch.csv", when: s => s.objects.some(o => o.visible && o.kind === "fixture" && o.params.authoredDmx),
      write: mvrPatchCsv, fidelity: () => "visual_only" },
    {
      path: "stage/rig.mvr",
      when: (s) => s.objects.some((o) => o.kind === "fixture" && o.visible),
      write: (s, extra) => rigMvr(s, { hierarchy: mvrHierarchy(extra) }),
      size: (s, extra) => rigMvr(s, { uuid: planUuid, hierarchy: mvrHierarchy(extra) }).byteLength,
      fidelity: () => "visual_only",
    },
  ],
  async (ctx) => ({ hierarchy: packOptions(ctx.options).mvrHierarchy }),
);
pure("dxf-stage", ["stage"], [{ path: "stage/layout.dxf", write: (scene, extra) => writeDxf(scene, extra === true) }], async (ctx) => cutsWalls(ctx.options));

// ---- BIM ----
const ifcOptions = (extra: unknown) => (extra ?? {}) as IfcOptions;
const ifcProfile = (options?: Record<string, unknown>) => (options?.ifcWriterProfile === 2 ? 2 : undefined);
pure("dxf-bim", ["bim"], [{ path: "bim/scene.dxf", write: (scene, extra) => writeDxf(scene, extra === true) }], async (ctx) => cutsWalls(ctx.options));
pure("ifc", ["bim"], [
  { path: "bim/scene.ifc", write: (s, extra) => writeIfc(s, fixedTime, ifcOptions(extra).site, ifcOptions(extra).profile),
    fidelity: (s, extra) => cutsOpenings(ifcOptions(extra).profile) ? ifcFidelity(s, ifcBodies(s, ifcOptions(extra)).geometries) : ifcFidelity(s) },
  { path: "bim/site-datum.json", when: (_, extra) => !!ifcOptions(extra).site, fidelity: () => "exact",
    write: (s, extra) => JSON.stringify({ format: "scenographist.ifc-site/1", sceneId: s.id, revision: s.revision,
      localFrame: "metres_z_up_right_handed", site: ifcOptions(extra).site, evidence: "authored_datum" }, null, 2) },
], async ctx => ({ site: packOptions(ctx.options).ifcSite, profile: ifcProfile(ctx.options) }));

/** Schedule CSV with the Architecture lens grouping (#18). */
export const SCHEDULE_HEADER = scheduleCsv([]).split(",");
export function writeSchedule(scene: Scene): string {
  return scheduleCsv(scheduleRows(drawnObjects(scene)), scene);
}
pure("schedule", ["bim"], [
  {
    path: "bim/schedule.csv",
    write: writeSchedule,
    fidelity: (s) =>
      scheduleRows(drawnObjects(s)).every((r) => r.provenance.every((p) => p === "exact")) ? "exact" : "visual_only",
  },
  {
    path:'bim/schedule-map.json',
    write:(s,extra)=>writeIfcScheduleMap(s,extra as number|undefined),
    fidelity:s=>scheduleRows(drawnObjects(s)).every(r=>r.provenance.every(p=>p==='exact'))?'exact':'visual_only',
  },
], async ctx => ifcProfile(ctx.options));

// ---- Engine ----
pure("glb-engine", ["engine"], [{
  path: "engine/scene.glb", write: (scene, extra) => {
    const profile = (extra as { profile?: number } | null)?.profile;
    return writeLayoutGlb(scene, profile !== undefined, cutsWindows(profile) ? "openings" : cutsDoors(profile));
  },
}], async (ctx) => ({ profile: writerProfile(ctx) }));
pure("engine-collision", ["engine"], [
  {
    path: "engine/collision.glb",
    when: (s) => exportColliders(s).length > 0,
    write: writeCollisionGlb,
    fidelity: collisionFidelity,
  },
], async (ctx) => ({ target: engineTarget(ctx), profile: writerProfile(ctx) }));
/** LOD1..3 keys persisted by the Games lens (#17); LOD0 is the object's own mesh. */
const lodPath = (id: string, level: number) => `engine/lods/${fileStem(id)}_lod${level}.glb`;
copies("engine-lods", ["engine"], async (scene) => {
  const lods = gamesSettings(scene);
  return drawnObjects(scene).flatMap((o) =>
    verifiedLodKeys(lods,o).map((key, i) => ({ path: lodPath(o.id, i + 1), key, label: `LOD${i + 1} of ${o.name}` })),
  );
});

export { ENGINE_TARGETS, type EngineTarget } from "./engine-profile";
function engineTarget(ctx: ExportContext): EngineTarget {
  return ENGINE_TARGETS.includes(ctx.options?.target as EngineTarget) ? (ctx.options!.target as EngineTarget) : "godot4";
}
function writerProfile(ctx: ExportContext) {
  const profile = ctx.options?.engineWriterProfile;
  if (profile !== undefined && profile !== 1 && profile !== 2 && profile !== 3) throw new Error("Unsupported frozen engine writer profile");
  return profile;
}
const ENGINE_NOTES: Record<EngineTarget, string> = {
  ue5: "Unreal Engine 5: import engine/scene.glb with the Interchange glTF importer; it converts metres to centimetres and Y up to Z up. engine/collision.glb nodes are named UCX_<object id>.",
  unity6: "Unity 6: import engine/scene.glb with glTFast; Unity is Y up and left handed, the importer flips Z. Use engine/collision.glb nodes as MeshColliders.",
  godot4: "Godot 4: import engine/scene.glb directly; Godot is Y up, right handed, metres. engine/collision.glb nodes are named <object id>-convcolonly; the importer makes each one a StaticBody3D named <object id> with a convex CollisionShape3D.",
};
pure(
  "engine-manifest",
  ["engine"],
  [
    {
      path: "engine/manifest.json",
      write: (scene, extra) => {
        const { target, variants, unstored, collision, textureSize, profile } = extra as {
          target: EngineTarget;
          profile?: number;
          variants?: Record<string, string[]>;
          unstored?: string[];
          collision?: boolean;
          textureSize?: number;
        };
        const objects = drawnObjects(scene);
        const lods = gamesSettings(scene);
        // collision: false (#160) leaves engine/collision.glb out of the package.
        const list = collision === false ? [] : exportColliders(scene, cutsDoors(profile));
        const solid = new Map(list.map((c) => [c.objectId, c]));
        const nodes = new Map<string, string[]>();
        nodeNames(list, target, profile !== undefined).forEach((name, i) => nodes.set(list[i].objectId, [...(nodes.get(list[i].objectId) ?? []), name]));
        const doors = cutsWindows(profile) ? openingCuts(scene.objects).doors : cutsDoors(profile) ? doorCuts(scene.objects).doors : null;
        // Windows are holes to look through; the collision file keeps the wall closed there.
        const closed = new Map<string, string[]>();
        if (cutsWindows(profile)) closedWindows(scene.objects).forEach((wall, id) => closed.set(wall, [...(closed.get(wall) ?? []), id]));
        const renderNames = profile !== undefined ? visualNames(scene) : null;
        return JSON.stringify(
          {
            generator: "Scenographist handoff export",
            scene: { id: scene.id, title: scene.title, revision: scene.revision },
            engine: target,
            note: renderNames && !solid.size ? "Import engine/scene.glb for visual review. This package contains no collision resource. A playable import requires collision evidence." : ENGINE_NOTES[target],
            ...(renderNames ? {
              profile: engineProfile(target, solid.size > 0, profile),
              appearance: { textureTransfers, displayTransform: null, ocioConfigDigest: null,
                fixtures: fixtureIntent(scene, objects) },
            } : {}),
            units: "metres",
            upAxis: "Y",
            handedness: "right",
            // Recorded for the importer only; textures stay embedded at source size.
            ...(textureSize ? { textureMaxPx: textureSize } : {}),
            layout: "engine/scene.glb",
            collision: solid.size ? "engine/collision.glb" : null,
            objects: objects.map((o) => {
              const c = solid.get(o.id);
              return {
                id: o.id,
                name: o.name,
                ...(renderNames ? { renderNode: renderNames.get(o.id), parentId: o.parentId, materialIntent: materialIntent(scene, o) } : {}),
                kind: o.kind,
                group: o.group,
                status: o.status,
                fidelity: o.provenance === "exact" ? "exact" : "visual_only",
                position_m: o.position,
                size_m: o.size,
                rotation_deg: o.rotation,
                // Only a mesh the package carries: one no longer stored is drawn as a box (model#425).
                mesh: o.asset && !unstored?.includes(o.id) ? `models/${fileStem(o.id)}.glb` : null,
                fbx: variants?.[o.id]?.includes("fbx") ? `models/${fileStem(o.id)}.fbx` : null,
                lods: verifiedLodKeys(lods,o).map((_, i) => lodPath(o.id, i + 1)),
                ...(doors?.has(o.id) ? { opensWall: doors.get(o.id) } : {}),
                collision: c
                  ? { node: nodes.get(c.objectId)![0], ...(nodes.get(c.objectId)!.length > 1 ? { nodes: nodes.get(c.objectId) } : {}), shape: c.shape, fidelity: c.visualOnly ? "visual_only" : "exact", ...(closed.has(o.id) ? { closedOpenings: closed.get(o.id) } : {}) }
                  : null,
              };
            }),
          },
          null,
          2,
        );
      },
    },
  ],
  async (ctx) => ({
    target: engineTarget(ctx),
    profile: writerProfile(ctx),
    variants: ctx.scene ? await variantFormats(ctx, ctx.scene) : {},
    unstored: ctx.scene ? await unstoredMeshes(ctx, ctx.scene) : [],
    ...(packOptions(ctx.options).collision === false ? { collision: false } : {}),
    ...(packOptions(ctx.options).textureSize ? { textureSize: packOptions(ctx.options).textureSize } : {}),
  }),
);

// ---- Generated meshes and their dress (#9) variants ----
/**
 * Variant keys for one object's asset: the dress job row whose r2_key or
 * output_keys holds the asset lists every format the provider returned.
 */
async function variantKeys(ctx: ExportContext, o: SceneObject): Promise<string[]> {
  if (!owned(ctx, o.asset)) return [];
  const row = await ctx.env.DB.prepare(
    "SELECT output_keys FROM generation_jobs WHERE user_id = ? AND (r2_key = ? OR instr(output_keys, ?) > 0) ORDER BY created_at DESC LIMIT 1",
  )
    .bind(ctx.userId, o.asset, JSON.stringify(o.asset))
    .first<{ output_keys: string | null }>();
  try {
    const keys = JSON.parse(row?.output_keys ?? "[]");
    return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === "string" && owned(ctx, k)) : [];
  } catch {
    return [];
  }
}
const extOf = (key: string) => key.split(".").pop()!.toLowerCase();
async function variantFormats(ctx: ExportContext, scene: Scene) {
  const out: Record<string, string[]> = {};
  for (const o of drawnObjects(scene).filter((x) => x.asset)) {
    const formats = (await variantKeys(ctx, o)).map(extOf);
    if (formats.length) out[o.id] = formats;
  }
  return out;
}
/** Objects whose own mesh the "models" writer leaves out, by the same test it uses. */
async function unstoredMeshes(ctx: ExportContext, scene: Scene) {
  const carried = new Set<string>();
  for (const o of assetObjects(scene)) if (owned(ctx, o.asset) && (await ctx.env.BUCKET.head(o.asset))) carried.add(o.id);
  return drawnObjects(scene).filter((o) => o.asset && !carried.has(o.id)).map((o) => o.id);
}
const variant = (format: "fbx" | "usdz") => async (scene: Scene, ctx: ExportContext) => {
  const out: { path: string; key: string; label: string }[] = [];
  for (const o of drawnObjects(scene).filter((x) => x.asset)) {
    const key = (await variantKeys(ctx, o)).find((k) => extOf(k) === format);
    if (key) out.push({ path: `models/${fileStem(o.id)}.${format}`, key, label: `${format.toUpperCase()} for ${o.name}` });
  }
  return out;
};
copies("models-fbx", ["engine"], variant("fbx"));
copies("models-usdz", ["bim"], variant("usdz"));

/**
 * Generated meshes: each object's stored GLB copied as its own file, always
 * visual only. Read one mesh at a time.
 */
registerFileContributor({
  id: "models",
  packs: ["previs", "engine"],
  async load(ctx) {
    const sizes: Record<string, number> = {};
    const snapshot = ctx.scene ?? null;
    if (!snapshot) return { sizes };
    for (const o of assetObjects(snapshot)) {
      if (!owned(ctx, o.asset)) continue;
      const head = await ctx.env.BUCKET.head(o.asset);
      if (head) sizes[o.id] = head.size;
    }
    return { sizes };
  },
  plan(scene, extra) {
    const { sizes } = (extra as { sizes?: Record<string, number> } | undefined) ?? {};
    return assetObjects(scene)
      .filter((o) => sizes?.[o.id] !== undefined)
      .map((o) => ({
        path: `models/${fileStem(o.id)}.glb`,
        writer: "models",
        estimatedBytes: sizes![o.id],
        fidelity: "visual_only" as const,
      }));
  },
  async write(path, scene, _extra, ctx) {
    const id = path.replace(/^models\//, "").replace(/\.glb$/, "");
    const o = scene.objects.find((x) => fileStem(x.id) === id);
    if (!o?.asset || !owned(ctx, o.asset)) throw new Error(`No stored mesh for ${id}`);
    const object = await ctx.env.BUCKET.get(o.asset);
    if (!object) throw new Error(`The stored mesh for ${o.name} is missing`);
    return new Uint8Array(await object.arrayBuffer());
  },
});

// Scene assignments accompany every pack, including nested/non-rendered parts.
pure("scene-materials",["previs","stage","bim","engine"],[{path:"materials.json",when:s=>s.objects.some(o=>effectiveMaterialKey(s,o)!==null),write:s=>JSON.stringify(materialManifest(s),null,2),fidelity:s=>fidelityOf(s.objects)}]);

// #133's saved contract, consumed by #140's four professional packs. No file
// is added for an existing scene without an enabled preset.
registerFileContributor({
  id:'experience-plan',packs:['previs','stage','engine','bim'],
  plan(scene) {const plan=experienceOf(scene);return plan?[{path:'experience/plan.json',writer:'experience-plan',estimatedBytes:new TextEncoder().encode(JSON.stringify(plan,null,2)+'\n').length,fidelity:'exact'}]:[];},
  write(_path,scene) {const plan=experienceOf(scene);if(!plan)throw new Error('No saved experience preset');return Promise.resolve(JSON.stringify(plan,null,2)+'\n');},
});

/**
 * #140's Experience/Exhibition packs from the saved preset (owner decision on
 * #47): stand drawing PDF, graphics schedule CSV and visitor route sheet CSV.
 * Each states the frozen source (take and scene revision). The power/AV
 * schedule is the separate experience-power-av contributor below.
 */
const EXPERIENCE_PACKS = [
  { path: 'experience/stand-drawing.pdf', fidelity: (s: Scene) => fidelityOfMark(provenanceMark(standObjects(s, experienceOf(s)!))) },
  { path: 'experience/graphics-schedule.csv', fidelity: (s: Scene) => fidelityOf(s.objects.filter((o) => experienceOf(s)!.equipment.some((e) => e.kind === 'graphics' && e.objectId === o.id))) },
  { path: 'experience/visitor-route.csv', fidelity: (s: Scene) => (analyzeExperience(experienceOf(s)!, s).zones.some((z) => z.visualOnly) ? 'visual_only' as const : 'exact' as const) },
];
async function packSource(ctx: ExportContext): Promise<PackSource> {
  const revision = ctx.scene?.revision ?? 0;
  const takeId = typeof ctx.options?.takeId === 'string' ? ctx.options.takeId : null;
  if (!takeId) return { revision, take: null };
  // The record captured with the package (#488): the take may have been renamed since.
  if (ctx.take?.id === takeId) return { revision, take: { number: ctx.take.number, name: ctx.take.name } };
  const take = await ctx.env.DB.prepare('SELECT number, name FROM takes WHERE id = ? AND user_id = ?').bind(takeId, ctx.userId).first<{ number: number; name: string }>();
  return { revision, take: take ? { number: take.number, name: take.name } : { number: null, name: null } };
}
async function writeExperiencePack(path: string, scene: Scene, source: PackSource, options?: Record<string, unknown>, day?: string): Promise<Uint8Array | string> {
  if (path === 'experience/stand-drawing.pdf') return standDrawingPdf(scene, source, { ...drawingOptions(options), date: day });
  if (path === 'experience/graphics-schedule.csv') return graphicsScheduleCsv(scene, source);
  if (path === 'experience/visitor-route.csv') return visitorRouteCsv(scene, source);
  throw new Error(`experience-packs does not write ${path}`);
}
registerFileContributor({
  id: 'experience-packs',
  packs: ['previs', 'stage', 'engine', 'bim'],
  async load(ctx) {
    const sizes: Record<string, number> = {};
    if (!ctx.scene || !experienceOf(ctx.scene)) return { sizes };
    const source = await packSource(ctx);
    for (const f of EXPERIENCE_PACKS) sizes[f.path] = size(await writeExperiencePack(f.path, ctx.scene, source, ctx.options, ctx.day));
    return { sizes, source };
  },
  plan(scene, extra) {
    if (!experienceOf(scene)) return [];
    const sizes = (extra as { sizes?: Record<string, number> } | undefined)?.sizes ?? {};
    return EXPERIENCE_PACKS.map((f) => ({ path: f.path, writer: 'experience-packs', estimatedBytes: sizes[f.path] ?? 8192, fidelity: f.fidelity(scene) }));
  },
  async write(path, scene, _extra, ctx) {
    // The source comes from the package's frozen options and captured take (ctx.take).
    return writeExperiencePack(path, scene, await packSource({ ...ctx, scene }), ctx.options, ctx.day);
  },
});
/** The shot list as CSV (#563). Only for a package stamped with the profile: an older one keeps its files. */
registerFileContributor({
  id: SHOT_WRITER,
  packs: ["previs"],
  async load(ctx) {
    if (ctx.options?.shotListWriterProfile !== 1 || !ctx.scene || !hasShots(ctx.scene)) return null;
    return { size: size(writeShotCsv(ctx.scene, await packSource(ctx))) };
  },
  plan(_scene, extra) {
    const loaded = extra as { size?: number } | null | undefined;
    return loaded?.size ? [{ path: SHOT_CSV, writer: SHOT_WRITER, estimatedBytes: loaded.size, fidelity: "exact" as const }] : [];
  },
  async write(path, scene, _extra, ctx) {
    if (path !== SHOT_CSV) throw new Error(`${SHOT_WRITER} does not write ${path}`);
    return writeShotCsv(scene, await packSource({ ...ctx, scene }));
  },
});
/**
 * Cues and sound sources (#543). Only for a package stamped with the profile:
 * an older one keeps its files and still says that it has neither.
 */
const timingSource = async (ctx: ExportContext): Promise<TimingSource> =>
  ({ ...await packSource(ctx), sceneId: ctx.sceneId, takeId: typeof ctx.options?.takeId === "string" ? ctx.options.takeId : null });
registerFileContributor({
  id: TIMING_WRITER,
  packs: ["previs", "stage", "engine", "bim"],
  async load(ctx) {
    if (ctx.options?.timingWriterProfile !== 1 || !ctx.scene) return null;
    const source = await timingSource(ctx), sizes: Record<string, number> = {};
    for (const path of timingPaths(ctx.scene)) sizes[path] = size(writeTimingFile(path, ctx.scene, source));
    return { sizes };
  },
  plan(scene, extra) {
    const sizes = (extra as { sizes?: Record<string, number> } | null | undefined)?.sizes;
    return sizes ? timingPaths(scene).map((path) => ({ path, writer: TIMING_WRITER, estimatedBytes: sizes[path] ?? 2048, fidelity: "exact" as const })) : [];
  },
  async write(path, scene, _extra, ctx) {
    return writeTimingFile(path, scene, await timingSource({ ...ctx, scene }));
  },
});
/**
 * Architectural sheets for the BIM pack (#140 H3): the Architecture lens's
 * dimensioned plan (walls, openings with swings, rooms, one dimension string per
 * wall) and an opening schedule, both stating the frozen source (take and scene
 * revision). Written only for a scene with a visible wall or opening.
 */
const ARCH_PATHS = { plan: "bim/plan.pdf", openings: "bim/opening-schedule.csv" } as const;
const archVisible = (s: Scene) => ({ ...s, objects: s.objects.filter((o) => o.visible) });
const hasArch = (s: Scene) => s.objects.some((o) => o.visible && (o.kind === "wall" || o.kind === "opening"));
async function writeArchSheet(path: string, scene: Scene, source: PackSource, day?: string): Promise<Uint8Array | string> {
  if (path === ARCH_PATHS.plan) return archPlanPdf(archVisible(scene), null, sourceText(source), day);
  if (path === ARCH_PATHS.openings) return openingScheduleCsv(scene, source);
  throw new Error(`arch-sheets does not write ${path}`);
}
registerFileContributor({
  id: "arch-sheets",
  packs: ["bim"],
  async load(ctx) {
    const sizes: Record<string, number> = {};
    if (!ctx.scene || !hasArch(ctx.scene)) return { sizes };
    const source = await packSource(ctx);
    for (const path of Object.values(ARCH_PATHS)) sizes[path] = size(await writeArchSheet(path, ctx.scene, source, ctx.day));
    return { sizes };
  },
  plan(scene, extra) {
    if (!hasArch(scene)) return [];
    const sizes = (extra as { sizes?: Record<string, number> } | undefined)?.sizes ?? {};
    const openings = scene.objects.filter((o) => o.visible && o.kind === "opening");
    return [
      { path: ARCH_PATHS.plan, writer: "arch-sheets", estimatedBytes: sizes[ARCH_PATHS.plan] ?? 16384, fidelity: fidelityOfMark(provenanceMark(archVisible(scene).objects)) },
      { path: ARCH_PATHS.openings, writer: "arch-sheets", estimatedBytes: sizes[ARCH_PATHS.openings] ?? 2048, fidelity: fidelityOf(openings) },
    ];
  },
  async write(path, scene, _extra, ctx) {
    // As for the experience packs, the source is the package's captured take.
    return writeArchSheet(path, scene, await packSource({ ...ctx, scene }), ctx.day);
  },
});
/**
 * Power/AV schedule (#140). One row per relevant saved device. Throw/range uses
 * the matching saved AV set-up (#135, av-scene.ts), resolved against the snapshot's
 * current geometry so stale, unbound or generated inputs never read measured.
 */
const savedAvSetups = (scene: Scene) => ([AV_KEY, AV_COMPARISON_KEY] as const).flatMap(key => {
  const saved = avOf(scene, key);
  return saved ? [{ ...saved, input: resolveAvInput(saved, scene) }] : [];
});
/** Cable schedule (#1151): one row per cable, then totals by type. */
const CABLE_PATH = 'rigging/cable-schedule.csv';
registerFileContributor({
  id: 'cable-schedule',
  packs: ['previs', 'stage', 'engine', 'bim'],
  plan: (scene) => {
    const cables = scene.objects.filter((o) => o.visible && o.kind === 'cable');
    return cables.length ? [{ path: CABLE_PATH, writer: 'cable-schedule', estimatedBytes: 512 + cables.length * 512, fidelity: fidelityOf(cables) }] : [];
  },
  async write(path, scene, _extra, ctx) {
    if (path !== CABLE_PATH) throw new Error(`cable-schedule does not write ${path}`);
    return cableScheduleCsv(scene, sourceText(await packSource({ ...ctx, scene })));
  },
});
const POWER_AV_PATH = 'experience/power-av-schedule.csv';
registerFileContributor({
  id: 'experience-power-av',
  packs: ['previs', 'stage', 'engine', 'bim'],
  async load(ctx) {
    if (!ctx.scene || !experienceOf(ctx.scene)) return {};
    return { bytes: size(powerAvScheduleCsv(ctx.scene, await packSource(ctx), savedAvSetups(ctx.scene))) };
  },
  plan(scene, extra) {
    const plan = experienceOf(scene);
    if (!plan) return [];
    const ids = new Set(relevantDevices(plan).map((e) => e.objectId));
    return [{ path: POWER_AV_PATH, writer: 'experience-power-av', estimatedBytes: (extra as { bytes?: number } | undefined)?.bytes ?? 4096, fidelity: fidelityOf(scene.objects.filter((o) => ids.has(o.id))) }];
  },
  async write(path, scene, _extra, ctx) {
    if (path !== POWER_AV_PATH) throw new Error(`experience-power-av does not write ${path}`);
    return powerAvScheduleCsv(scene, await packSource({ ...ctx, scene }), savedAvSetups(scene));
  },
});
