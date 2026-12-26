/**
 * What this particular package does with each advertised target (#842). The
 * target table says which formats Scenographist can write; this says whether
 * the planned files include one, and if not, why. Pure: it reads the same
 * scene, options and loaded extras the files were planned from.
 *
 * - included: its files are in the plan, listed by path.
 * - omitted: the scene has something for it that is not being written. The
 *   package is then not complete.
 * - optional: the scene has nothing for it, so nothing is missing.
 * - unavailable: it cannot be written here at all.
 */
import { effectiveMaterialKey, type Scene, type SceneObject } from "../../../shared/scene";
import { colliders } from "../../../shared/lens/games/collision";
import { gamesSettings, verifiedLodKeys } from "../../../shared/lens/games/schema";
import { filmSettings } from "../../../shared/lens/film/schema";
import { scoreOf } from "../../../shared/playback/score";
import { soundLayoutOf } from "../../../shared/sound/layout";
import type { WorldParams } from "../../../shared/world";
import { assetObjects, cameraObjects, lightObjects } from "./usda";
import { WORLD_SPLAT_FORMATS } from "./contributors";
import { packOptions } from "./options";
import { fileStem } from "./paths";
import type { PackKind, PlannedFile } from "./registry";
import type { ExportTarget } from "./targets";

export type InPackageState = "included" | "omitted" | "optional" | "unavailable";
export interface InPackage {
  state: InPackageState;
  /** Exact package paths; empty unless included. */
  paths: string[];
  /** Why it is not included, or what an included target leaves out. */
  reason: string | null;
}
export type PackageTarget = ExportTarget & { inPackage: InPackage };

interface Source {
  /** The scene before package options. */
  original: Scene;
  /** The scene the files are written from. */
  exported: Scene;
  extras: Record<string, unknown>;
  options?: Record<string, unknown>;
  files: PlannedFile[];
}
interface Rule {
  one: string;
  many: string;
  /** What the scene lacks when there is nothing to write, and how to add it. */
  none: string;
  /** Everything in the unfiltered scene this target would describe. */
  items(source: Source): { id: string }[];
  /** Why an item still in the exported scene is not written, or null when it is. */
  unwritten?(item: SceneObject, source: Source): string | null;
}

/** Hidden objects count as something the package leaves out. */
const shown = (scene: Scene): Scene => ({ ...scene, objects: scene.objects.map((o) => ({ ...o, visible: true })) });
const hidden = (o: SceneObject) => (o.visible ? null : "hidden in the scene");
/** A copied file is planned only when storage has it. */
const missingCopy = ({ files }: Source, prefix: string) =>
  files.some((f) => f.path.startsWith(prefix)) ? null : "missing from storage";

const RULES: Record<string, Rule> = {
  "stage-mvr": {
    one: "lighting fixture", many: "lighting fixtures",
    none: "This scene has no lighting fixtures. Add one in Light plot to include the rig.",
    items: ({ original }) => original.objects.filter((o) => o.kind === "fixture"),
    unwritten: hidden,
  },
  "build-sheet-cut-lists": {
    one: "build sheet", many: "build sheets",
    none: "No object in this scene has a build sheet. Make one from an object's Build sheet to include its cut list.",
    items: ({ original, extras }) => {
      const pieces = (extras["build-sheet-cut-lists"] as { piece: { object_id: string } }[] | undefined) ?? [];
      return original.objects.filter((o) => pieces.some((p) => p.piece.object_id === o.id));
    },
  },
  "scene-materials": {
    one: "object with a material", many: "objects with a material",
    none: "No object has a scene material. Assign one to include the list.",
    items: ({ original }) => original.objects.filter((o) => effectiveMaterialKey(original, o) !== null),
  },
  models: {
    one: "generated model", many: "generated models",
    none: "This scene has no generated models.",
    items: ({ original }) => assetObjects(shown(original)),
    unwritten: (o, source) => hidden(o) ?? missingCopy(source, `models/${fileStem(o.id)}.glb`),
  },
  "usd-cameras-lights": {
    one: "camera or light", many: "cameras or lights",
    none: "This scene has no cameras or lighting fixtures.",
    items: ({ original }) => [...cameraObjects(original), ...lightObjects(shown(original))],
    unwritten: (o) => (o.kind === "camera" ? null : hidden(o)),
  },
  "film-shotlist": {
    one: "shot", many: "shots",
    none: "This scene has no shots. Add one in the Film lens to include the list.",
    items: ({ original }) => filmSettings(original).shots.map((s) => ({ id: s.id })),
  },
  "world-splat": {
    one: "world", many: "worlds",
    none: "This scene has no world plate.",
    items: ({ original }) => original.objects.filter((o) => o.kind === "world"),
    unwritten: (o, source) => {
      const p = o.params as Partial<WorldParams>;
      const format = (p.splatFormat ?? p.splatKey?.split(".").pop() ?? "").toLowerCase();
      return hidden(o) ?? (!p.splatKey ? "not generated yet" : !WORLD_SPLAT_FORMATS.includes(format) ? "not stored as PLY or SPZ"
        : missingCopy(source, `previs/world/${fileStem(o.id)}.`));
    },
  },
  "engine-collision": {
    one: "solid object", many: "solid objects",
    none: "This scene has no solid objects to collide with.",
    items: ({ original }) => colliders(shown(original).objects.filter((o) => o.kind !== "world")).map((c) => ({ id: c.objectId })),
    unwritten: (o, { options }) => hidden(o) ?? (packOptions(options).collision === false ? "turned off by the Collision option" : null),
  },
  "engine-lods": {
    one: "object with LODs", many: "objects with LODs",
    none: "No LODs have been saved. Make them in the Games lens to include them.",
    items: ({ original }) => {
      const lods = gamesSettings(original).lods;
      return original.objects.filter((o) => lods[o.id]?.length);
    },
    unwritten: (o, source) => hidden(o)
      ?? (!verifiedLodKeys(gamesSettings(source.original), o).length ? "out of date with their source model; remake the LODs"
        : !verifiedLodKeys(gamesSettings(source.exported), o).length ? "turned off by the LOD option"
        : missingCopy(source, `engine/lods/${fileStem(o.id)}_lod`)),
  },
  timing: {
    one: "cue or sound source", many: "cues and sound sources",
    none: "This scene has no cues or sound sources.",
    // A value that cannot be read still counts, so it never looks like an empty one.
    items: ({ original }) => {
      const score = scoreOf(original), sound = soundLayoutOf(original);
      return [
        ...(score.status === "ok" ? score.score.cues.map(({ id }) => ({ id })) : score.status === "legacy" ? [] : [{ id: "score" }]),
        ...(sound.state === "present" ? sound.layout.emitters.map(({ id }) => ({ id })) : sound.state === "absent" ? [] : [{ id: "sound" }]),
      ];
    },
  },
  "arch-sheets": {
    one: "wall or opening", many: "walls or openings",
    none: "This scene has no walls or openings.",
    items: ({ original }) => original.objects.filter((o) => o.kind === "wall" || o.kind === "opening"),
    unwritten: hidden,
  },
};

/** Files a provider may or may not have returned: nothing here can make one. */
const PROVIDER_FORMATS: Record<string, "fbx" | "usdz"> = { "models-fbx": "fbx", "models-usdz": "usdz" };

/** "3 lighting fixtures are not in it: 2 hidden in the scene, 1 left out by the package options." */
function leftOut(rule: Rule, source: Source, included: boolean): { total: number; missing: number; text: string } {
  const items = rule.items(source);
  const kept = new Map(source.exported.objects.map((o) => [o.id, o]));
  const known = new Set(source.original.objects.map((o) => o.id));
  const why = new Map<string, number>();
  for (const { id } of items) {
    const object = kept.get(id);
    const reason = !known.has(id) ? null // not an object (a shot): only its file can be missing
      : !object ? "left out by the package options" : rule.unwritten?.(object, source) ?? null;
    if (reason) why.set(reason, (why.get(reason) ?? 0) + 1);
  }
  const missing = [...why.values()].reduce((a, b) => a + b, 0);
  const list = [...why].map(([reason, n]) => `${n} ${reason}`).join(", ");
  const noun = `${missing} ${missing === 1 ? rule.one : rule.many} ${missing === 1 ? "is" : "are"} not ${included ? "in it" : "written"}`;
  return { total: items.length, missing, text: `${noun}: ${list}.` };
}

function statusOf(target: ExportTarget, source: Source): InPackage {
  if (target.status !== "Built in")
    return { state: "unavailable", paths: [], reason: target.reason ?? "This format cannot be written yet." };
  const writer = target.writers?.[0] ?? "";
  const paths = source.files.filter((f) => target.writers?.includes(f.writer)).map((f) => f.path);
  const provider = PROVIDER_FORMATS[writer];
  if (provider) {
    if (paths.length) return { state: "included", paths, reason: null };
    return assetObjects(source.original).length
      ? { state: "unavailable", paths, reason: `No ${provider.toUpperCase()} is stored for this scene's generated models, and none is converted.` }
      : { state: "optional", paths, reason: "This scene has no generated models." };
  }
  const rule = RULES[writer];
  const out = rule && leftOut(rule, source, paths.length > 0);
  if (paths.length) return { state: "included", paths, reason: out?.missing ? out.text : null };
  if (out && !out.total) return { state: "optional", paths, reason: rule.none };
  return { state: "omitted", paths, reason: out?.missing ? out.text : "No file was planned for this target." };
}

export function packageTargets(kind: PackKind, targets: ExportTarget[], source: Source): { targets: PackageTarget[]; complete: boolean } {
  const rows = targets.filter((t) => t.pack === kind).map((t) => ({ ...t, inPackage: statusOf(t, source) }));
  // Complete: every part of the scene this pack can carry is in it.
  const complete = source.exported.objects.length === source.original.objects.length && rows.every(({ inPackage: p }) => p.state !== "omitted" && !(p.state === "included" && p.reason));
  return { targets: rows, complete };
}
