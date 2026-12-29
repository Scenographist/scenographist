/**
 * Package planning (#20): a pure function from a scene, a pack kind and the
 * contributors' loaded extras to the exact file tree, with fidelity per file
 * and inline warnings. Nothing is written here.
 */
import { fixtureLightWarning } from "../../../shared/lens/stage/light";
import { cableWarning, equipmentWarning } from "../../../shared/equipment/catalogue";
import { effectiveMaterialKey } from "../../../shared/scene";
import {experienceOf} from '../../../shared/lens/experience/saved';
import { SOURCE_MATERIAL_WARNING } from "../../../shared/materials";
import type { Scene } from "../../../shared/scene";
import "./contributors";
import "./package-info";
import { contributorsFor, type ExportContext, type PackKind, type PlannedFile } from "./registry";
import { builtInWriters, EXPORT_TARGETS, type ExportTarget } from "./targets";
import { drawnObjects } from "./geometry";
import { ifcWarnings } from "./ifc-geometry";
import { cutsOpenings, ifcBodies, inspectSiteOpenings, type IfcOptions } from "./ifc-site";
import { ifcNotice } from "./ifc";
import { mvrWarnings } from "../../../shared/export/mvr";
import { timedOmissions } from "../../../shared/export/timed-omissions";
import { TIMING_WRITER } from "../../../shared/export/timing-files";
import { gamesSettings, verifiedLodKeys } from "../../../shared/lens/games/schema";
import { packOptions } from "./options";
import { cutsDoors, cutsWindows } from "./collision";
import { blockedDoors, closedWindows, MAX_WALL_PIECES, uncutOpenings } from "../../../shared/lens/games/doorways";
import { envelopeWarning } from "../../../shared/lens/stage/envelope";
import { displayUnitsFor } from "../../../shared/units";
import { fileStem } from "./paths";
import type { WorldParams } from "../../../shared/world";

/** Writers that copy generated or provider meshes: always visual only. */
const MESH_WRITERS = new Set(["models", "models-fbx", "models-usdz", "engine-lods"]);

export interface PackagePlan {
  kind: PackKind;
  files: PlannedFile[];
  warnings: string[];
  targets: ExportTarget[];
  totalBytes: number;
}

export async function loadExtras(ctx: ExportContext, kind: PackKind) {
  const extras: Record<string, unknown> = {};
  for (const c of contributorsFor(kind)) extras[c.id] = c.load ? await c.load(ctx) : undefined;
  return extras;
}

/** Provider copies whose file references the export check cannot follow (#560), or not in every case, by path. */
export function uncheckedCopies(files: Pick<PlannedFile, "writer" | "path">[]): string[] {
  const out: string[] = [];
  const note = (writer: string, type: string, links: string, advice: (one: boolean) => string) => {
    const paths = files.filter((f) => f.writer === writer).map((f) => f.path), one = paths.length === 1;
    if (paths.length) out.push(`${paths.length} ${type} ${one ? "copy is" : "copies are"} as the generation provider returned ${one ? "it" : "them"}, and ${links} are not checked: ${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}. ${advice(one)}`);
  };
  note("models-fbx", "FBX", "links to textures", () => "If a texture is missing, use the GLB of the same object.");
  note("models-usdz", "USDZ", "links in binary USD layers", (one) => `Open ${one ? "it" : "each one"} before you send the package.`);
  return out;
}

export function blockoutWarning(scene: Scene, kind?:PackKind): string | null {
  const objects = drawnObjects(scene).filter((o) => o.status === "blockout"), n=objects.length;
  if (!n) return null;
  if(kind==='bim')return `${n} ${n===1?'object is':'objects are'} still blockout; IFC uses supported authored parametric bodies or labelled bounding-box proxies.`;
  const preview=objects.some(o=>effectiveMaterialKey(scene,o)!==null);
  return `${n} ${n === 1 ? "object is" : "objects are"} still blockout and will export as ${preview?'layout boxes with scene material previews':'grey boxes'}`;
}

const num = (v: number) => String(Math.round(v * 1000) / 1000).replace("-", "\u2212");

/**
 * Owner decision (#148 option C): a copied world plate is the raw capture, so
 * readiness names every placement value Studio applies that the file does not
 * carry. The values are the stored params `worldFrame()` reads.
 */
export function worldPlacementWarnings(scene: Scene, files: PlannedFile[]): string[] {
  const out: string[] = [];
  for (const f of files.filter((x) => x.writer === "world-splat")) {
    const o = scene.objects.find((x) => x.kind === "world" && f.path.startsWith(`previs/world/${fileStem(x.id)}.`));
    if (!o) continue;
    const p = o.params as Partial<WorldParams>;
    const scale = p.metricScale ?? 1, ground = p.groundOffset ?? 0, yaw = p.yaw ?? 0, flip = p.flipY ?? true;
    const parts = [
      scale !== 1 && `scale \u00d7${num(scale)}`,
      ground !== 0 && `ground ${num(ground)} m`,
      yaw !== 0 && `yaw ${num(yaw)}\u00b0`,
      flip && "upright flip (180\u00b0 about X)",
    ].filter((x): x is string => !!x);
    if (!parts.length) continue;
    const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
    out.push(`World ${o.name} is exported unplaced (${f.path}): ${list} ${parts.length === 1 ? "is" : "are"} not applied`);
  }
  return out;
}

const wholeWalls = (list: { name: string }[]) =>
  `${list.slice(0, 5).map((o) => o.name).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}: not cut out, so the wall is written whole there. An opening cuts a wall when the wall is its parent, it lies flat in that wall, a window passes right through it, and some of the wall is left, in at most ${MAX_WALL_PIECES.toLocaleString("en-GB")} pieces.`;

export function planPackage(
  scene: Scene,
  kind: PackKind,
  extras: Record<string, unknown>,
  options?: Record<string, unknown>,
): PackagePlan {
  const allowed = builtInWriters(kind);
  // collision: false (#160) leaves the collision meshes out.
  if (packOptions(options).collision === false) allowed.delete("engine-collision");
  const files: PlannedFile[] = [];
  for (const c of contributorsFor(kind)) {
    if (!allowed.has(c.id)) continue; // a target that is not Built in writes nothing
    for (const f of c.plan(scene, extras[c.id])) {
      if (files.some((x) => x.path === f.path))
        throw new Error(`Two writers planned ${f.path}`);
      // A copied or generated mesh is never exact, whatever a writer reports.
      files.push(MESH_WRITERS.has(f.writer) ? { ...f, fidelity: "visual_only" } : f);
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const warnings: string[] = [];
  if(kind==='engine') {
    if (!files.some(f => f.writer === "engine-collision")) warnings.push("No collision resource is included. Visual import cannot qualify this package as playable.");
    const collision = extras["engine-collision"] as { profile?: number } | undefined;
    const blocked = cutsDoors(collision?.profile) ? blockedDoors(scene.objects) : [];
    if (blocked.length) warnings.push(`${blocked.slice(0, 5).map((o) => o.name).join(", ")}${blocked.length > 5 ? ` and ${blocked.length - 5} more` : ""}: the wall stays closed here. A door opens a wall when the wall is its parent, it lies flat in that wall, and some of the wall is left around it.`);
    if (cutsWindows(collision?.profile)) {
      const windows = uncutOpenings(scene.objects).filter((o) => !blocked.includes(o));
      if (windows.length) warnings.push(wholeWalls(windows));
      const seen = closedWindows(scene.objects).size;
      if (seen && files.some((f) => f.writer === "engine-collision"))
        warnings.push(`${seen} ${seen === 1 ? "window is" : "windows are"} open in scene.glb and closed in collision.glb, so a player sees through and cannot pass.`);
    }
    const settings=gamesSettings(scene);
    for(const object of drawnObjects(scene)) if(settings.lods[object.id]?.length && !verifiedLodKeys(settings,object).length)
      warnings.push(`${object.name}: LODs omitted because their source model is unverified or has changed; remake LODs.`);
  }
  const outside = kind === "stage" && envelopeWarning(scene, displayUnitsFor(scene));
  if (outside) warnings.push(outside);
  if ((extras["usd-previs"] as { cut?: boolean } | undefined)?.cut || extras["dxf-stage"] === true || extras["dxf-bim"] === true) {
    const whole = uncutOpenings(scene.objects);
    if (whole.length) warnings.push(wholeWalls(whole));
  }
  if (files.some((f) => f.writer === "stage-mvr")) warnings.push(...mvrWarnings(scene));
  warnings.push(...worldPlacementWarnings(scene, files));
  if(files.some(f=>f.writer==='ifc')){
    const ifc = extras.ifc as IfcOptions | undefined, site = packOptions(options).ifcSite;
    warnings.push(...ifcWarnings(scene, site ? inspectSiteOpenings(scene) : undefined,
      cutsOpenings(ifc?.profile) ? { ...ifcBodies(scene, ifc), notice: ifcNotice(ifc!) } : undefined));
  }
  if(scene.objects.some(o=>effectiveMaterialKey(scene,o)!==null)) warnings.push(SOURCE_MATERIAL_WARNING);
  const equipment = equipmentWarning(scene);
  if (equipment) warnings.push(equipment);
  const lights = fixtureLightWarning(scene.objects);
  if (lights) warnings.push(lights);
  const cables = cableWarning(scene);
  if (cables) warnings.push(cables);
  const blockout = blockoutWarning(scene,kind);
  if (blockout) warnings.push(blockout);
  const generated = drawnObjects(scene).filter((o) => o.asset);
  const copied = new Set(files.filter((f) => f.writer === "models").map((f) => f.path));
  const missing = generated.filter((o) => !copied.has(`models/${fileStem(o.id)}.glb`));
  if (contributorsFor(kind).some((c) => c.id === "models") && missing.length)
    warnings.push(
      `${missing.length} generated ${missing.length === 1 ? "object has" : "objects have"} no stored mesh and will export as ${missing.length === 1 ? "a box" : "boxes"} only`,
    );
  // BIM copies a USDZ when the dress job stored one; otherwise boxes only.
  const boxed = generated.filter((o) => !files.some((f) => f.path === `models/${fileStem(o.id)}.usdz`));
  if (boxed.length && (kind === "bim" || kind === "stage"))
    warnings.push(
      `${boxed.length} generated ${boxed.length === 1 ? "object is" : "objects are"} written as nominal bounding boxes marked visual only; no generated mesh is written`,
    );
  warnings.push(...uncheckedCopies(files));
  warnings.push(...timedOmissions(scene, files.some((f) => f.writer === TIMING_WRITER)));
  if (!drawnObjects(scene).length) warnings.push("The scene has no visible objects");
  return {
    kind,
    files,
    warnings,
    targets: EXPORT_TARGETS.filter((t) => t.pack === kind&&(!t.requiresExperience||experienceOf(scene)!==null)&&(!t.requiresCables||cables!==null)),
    totalBytes: files.reduce((s, f) => s + f.estimatedBytes, 0),
  };
}
