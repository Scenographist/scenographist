/**
 * Package planning (#20): a pure function from a scene, a pack kind and the
 * contributors' loaded extras to the exact file tree, with fidelity per file
 * and inline warnings. Nothing is written here.
 */
import { effectiveMaterialKey } from "../../../shared/scene";
import {experienceOf} from '../../../shared/lens/experience/saved';
import { SOURCE_MATERIAL_WARNING } from "../../../shared/materials";
import type { Scene } from "../../../shared/scene";
import "./contributors";
import { contributorsFor, type ExportContext, type PackKind, type PlannedFile } from "./registry";
import { builtInWriters, EXPORT_TARGETS, type ExportTarget } from "./targets";
import { drawnObjects } from "./geometry";
import { ifcWarnings } from "./ifc-geometry";
import { mvrWarnings } from "../../../shared/export/mvr";
import { gamesSettings, verifiedLodKeys } from "../../../shared/lens/games/schema";
import { packOptions } from "./options";
import { fileStem } from "./paths";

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

export function blockoutWarning(scene: Scene, kind?:PackKind): string | null {
  const objects = drawnObjects(scene).filter((o) => o.status === "blockout"), n=objects.length;
  if (!n) return null;
  if(kind==='bim')return `${n} ${n===1?'object is':'objects are'} still blockout; IFC uses supported authored parametric bodies or labelled bounding-box proxies.`;
  const preview=objects.some(o=>effectiveMaterialKey(scene,o)!==null);
  return `${n} ${n === 1 ? "object is" : "objects are"} still blockout and will export as ${preview?'layout boxes with scene material previews':'grey boxes'}`;
}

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
    const settings=gamesSettings(scene);
    for(const object of drawnObjects(scene)) if(settings.lods[object.id]?.length && !verifiedLodKeys(settings,object).length)
      warnings.push(`${object.name}: LODs omitted because their source model is unverified or has changed; remake LODs.`);
  }
  if (files.some((f) => f.writer === "stage-mvr")) warnings.push(...mvrWarnings(scene));
  if(files.some(f=>f.writer==='ifc'))warnings.push(...ifcWarnings(scene));
  if(scene.objects.some(o=>effectiveMaterialKey(scene,o)!==null)) warnings.push(SOURCE_MATERIAL_WARNING);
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
  if (!drawnObjects(scene).length) warnings.push("The scene has no visible objects");
  return {
    kind,
    files,
    warnings,
    targets: EXPORT_TARGETS.filter((t) => t.pack === kind&&(!t.requiresExperience||experienceOf(scene)!==null)),
    totalBytes: files.reduce((s, f) => s + f.estimatedBytes, 0),
  };
}
