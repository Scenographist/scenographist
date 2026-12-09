/**
 * Per-pack export options (#160). Every option is optional and its absence
 * keeps the package exactly as before: same files, same bytes. Options that
 * remove objects or LODs are applied to the scene the package is planned and
 * written from, so every file and the engine manifest agree on what is in it.
 * Nothing here can raise a file's fidelity: removing objects only ever leaves
 * fewer, and a generated mesh is never marked exact (see planPackage).
 */
import { z } from "zod";
import type { Scene } from "../../../shared/scene";
import { gamesSettings } from "../../../shared/lens/games/schema";
import { layout, type Shape } from "../../../shared/export/drawing";
import { filmPlanShapes, stagePlanShapes, stageSectionShapes } from "../../../shared/export/plans";
import { MVR_HIERARCHIES } from "../../../shared/export/mvr";

export const PLAN_SCALES = [20, 25, 50, 100, 200] as const;
export const PAPER_SIZES = ["A4", "A3", "A2", "A1", "A0"] as const;
export const TEXTURE_SIZES = [512, 1024, 2048, 4096] as const;

/** Option fields of exportRequestSchema besides target and takeId. */
export const packOptionFields = {
  /** Blockout objects: grey boxes (default) or left out of every file. */
  blockout: z.enum(["boxes", "omit"]).optional(),
  /** Visual-only (generated) objects: measured proxies (default) or left out. */
  visualOnly: z.enum(["proxies", "omit"]).optional(),
  /** Requested maximum texture edge in pixels, recorded for the importer. */
  textureSize: z.literal(TEXTURE_SIZES).optional(),
  /** LOD0 only (no LOD files) or LOD0 to LOD2; default every saved LOD. */
  lods: z.enum(["lod0", "lod0-2"]).optional(),
  /** false leaves the collision meshes out; default writes them. */
  collision: z.boolean().optional(),
  /** Drawing scale denominator for the plan PDFs; default 1:50 stage, 1:100 film plan. */
  planScale: z.literal(PLAN_SCALES).optional(),
  /** Smallest ISO sheet for the plan PDFs; a larger one is used when the drawing does not fit. */
  paper: z.enum(PAPER_SIZES).optional(),
  /** Rig MVR structure: nested groups (default) or flat, for receivers that do not compose nested group transforms. */
  mvrHierarchy: z.enum(MVR_HIERARCHIES).optional(),
};

const packOptionsSchema = z.object(packOptionFields);
export type PackOptions = z.infer<typeof packOptionsSchema>;

/** Narrow stored options (a package row's JSON) to the pack options. */
export function packOptions(options: Record<string, unknown> | undefined): PackOptions {
  const parsed = packOptionsSchema.safeParse(options ?? {});
  return parsed.success ? parsed.data : {};
}

/**
 * The scene a package is planned and written from. Returns the same object
 * when no option changes it, so a request without options is unchanged.
 */
export function exportScene(scene: Scene, options: Record<string, unknown> | undefined): Scene {
  const o = packOptions(options);
  let out = scene;
  const drop = new Set<string>();
  for (const obj of scene.objects) {
    if (o.blockout === "omit" && obj.status === "blockout") drop.add(obj.id);
    if (o.visualOnly === "omit" && (obj.provenance !== "exact" || obj.asset !== null)) drop.add(obj.id);
  }
  if (drop.size) {
    // Children of a removed object go with it (parts, openings in a wall).
    let grew = true;
    while (grew) {
      grew = false;
      for (const obj of scene.objects)
        if (!drop.has(obj.id) && obj.parentId && drop.has(obj.parentId)) {
          drop.add(obj.id);
          grew = true;
        }
    }
    out = { ...out, objects: scene.objects.filter((x) => !drop.has(x.id)) };
  }
  if (o.lods && scene.settings["lens-games"] !== undefined) {
    const games = gamesSettings(scene);
    const keep = o.lods === "lod0" ? 0 : 2;
    const lods = Object.fromEntries(
      Object.entries(games.lods).map(([id, keys]) => [id, keys.slice(0, keep)]).filter(([, keys]) => keys.length),
    );
    out = { ...out, settings: { ...out.settings, "lens-games": { ...games, lods } } };
  }
  return out;
}

/**
 * Plan-time warnings for the options: what was left out, a sheet that the
 * drawing outgrew, and options the writers record rather than apply.
 */
export function optionWarnings(kind: string, options: Record<string, unknown> | undefined, original: Scene, exported: Scene): string[] {
  const o = packOptions(options);
  const out: string[] = [];
  const omitted = original.objects.length - exported.objects.length;
  if (omitted > 0)
    out.push(`${omitted} ${omitted === 1 ? "object is" : "objects are"} left out by the package options`);
  if (kind === "engine" && o.textureSize)
    out.push(
      `Textures stay embedded in each generated GLB at their source size; ${o.textureSize} px is recorded in engine/manifest.json as the import limit, not applied.`,
    );
  if (kind === "stage" && o.mvrHierarchy === "flat")
    out.push(
      "Rig MVR is flat: every fixture and position is written at the layer root with its world transform, so group nesting is not kept. Poses, UUIDs and patch are unchanged.",
    );
  if (o.paper && (kind === "stage" || kind === "previs")) {
    const drawings: [string, Shape[], number][] =
      kind === "stage"
        ? [["ground plan", stagePlanShapes(exported), o.planScale ?? 50], ["section", stageSectionShapes(exported), o.planScale ?? 50]]
        : [["camera plan", filmPlanShapes(exported), o.planScale ?? 100]];
    for (const [name, shapes, scale] of drawings) {
      const sheet: string = layout(shapes, scale, o.paper).sheet.name;
      if (sheet !== o.paper) out.push(`The ${name} does not fit ${o.paper} at 1:${scale}; it is drawn on ${sheet}.`);
    }
  }
  return out;
}

/** Drawing overrides for the plan PDFs, when the options set any. */
export function drawingOptions(options: Record<string, unknown> | undefined): { scale?: number; paper?: PackOptions["paper"] } {
  const o = packOptions(options);
  return { ...(o.planScale ? { scale: o.planScale } : {}), ...(o.paper ? { paper: o.paper } : {}) };
}
