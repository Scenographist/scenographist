/**
 * Which exact shape stands for each production component (#1157), or why there
 * is none yet. The shapes are first-party and worked out from the piece's own
 * settings; models of real products wait for a sourcing decision (#1190).
 */
import { cabinetLayout } from "./geometry";
import { paramsOf } from "./schema";
import { add, rotate, type Vec3 } from "../lens/geometry";
import type { LedWallParams } from "../lens/film/schema";
import type { LightingPositionParams, SeatingBlockParams } from "../lens/stage/schema";
import type { NativeComposition } from "../native/composition";
import { isProductionKind, MOST_TRIANGLES, productionTriangles, type ProductionRecipe } from "../native/production";
import { canonicalNativeJson, nativeRecipeSchema, type NativeRecipe } from "../native/recipe";
import type { Scene, SceneObject } from "../scene";

/** Where every shape here comes from. */
export const EXACT_SOURCE = { source: "Scenographist, generated from the component's settings", licence: "First-party. No third-party model or data" } as const;
/** Figures no setting gives, in metres. Drawing values, not product data. */
export const DRAWN = { pipe: 0.048, chair: 0.85, curvedScreen: 0.1 } as const;
/** Planning marks and working equipment that are never in a finished picture. */
const NEVER = new Set(["camera", "cable", "rigging_point"]);
const NO_MODEL: Record<string, string> = {
  loudspeaker: "There is no exact loudspeaker model yet", projector: "There is no exact projector model yet", fixture: "There is no exact light model yet",
  hoist: "There is no exact hoist model yet", distribution: "There is no exact model of this equipment yet", standing_area: "There is no exact model of a person yet",
};
type Shape = NativeRecipe extends infer R ? (R extends NativeRecipe ? Omit<R, "version" | "units" | "id" | "revision" | "name"> : never) : never;
export type ExactShape = { recipe: Shape; position: Vec3; rotation: Vec3 } | { reason: string };

function build(o: SceneObject): ExactShape {
  const { width, height, depth } = o.size, box = { width, height, depth };
  /** The shape stands on its base; an object is placed by its middle. */
  const based = (recipe: Shape, h = height): ExactShape => ({ recipe, position: add(o.position, rotate({ x: 0, y: -h / 2, z: 0 }, o.rotation)), rotation: o.rotation });
  switch (o.kind) {
    case "truss": { const p = paramsOf(o, "truss")!; return based({ kind: "truss", ...box, form: p.type, section: p.section }); }
    case "lighting_position": {
      const p = o.params as LightingPositionParams;
      return p.type === "truss" ? based({ kind: "truss", ...box, form: "straight", section: "square" }) : based({ kind: "pipe", width: p.length, height: DRAWN.pipe, depth: DRAWN.pipe }, DRAWN.pipe);
    }
    case "masking": return based({ kind: "panel", ...box });
    case "projection_surface": return paramsOf(o, "projection_surface")!.type === "gauze" ? { reason: "A gauze needs a see-through material, which the still renderer does not have" } : based({ kind: "panel", ...box });
    case "led_screen": {
      const layout = cabinetLayout(o.size, paramsOf(o, "led_screen")!);
      return layout.whole ? based({ kind: "led_panels", ...box, columns: layout.columns, rows: layout.rows }) : { reason: "Its cabinets do not fill the screen evenly" };
    }
    case "led_wall": {
      const p = o.params as LedWallParams, width = 2 * p.radius * (p.arc >= 180 ? 1 : Math.sin((p.arc * Math.PI) / 360));
      return based({ kind: "curved_screen", width, height: p.height, depth: DRAWN.curvedScreen, arc: p.arc });
    }
    case "seating_block": {
      // Seats stand on their own floor level and only turn about the vertical, as the sightlines count them.
      const p = o.params as SeatingBlockParams;
      return { recipe: { kind: "seating", width: p.seatsPerRow * p.seatSpacing, height: (p.rows - 1) * p.risePerRow + DRAWN.chair, depth: p.rows * p.rowSpacing, rows: p.rows, seatsPerRow: p.seatsPerRow, rise: p.risePerRow },
        position: { x: o.position.x, y: p.floorLevel, z: o.position.z }, rotation: { x: 0, y: o.rotation.y, z: 0 } };
    }
    default: return { reason: NO_MODEL[o.kind] ?? "There is no exact shape for this type" };
  }
}
const recipeOf = (shape: Shape, id: string, name: string) => nativeRecipeSchema.safeParse({ version: 1, units: "m", id, revision: 0, name, ...shape });
/** The exact shape of a component, the reason it has none, or null when it is never in a finished picture. */
export function exactShape(o: SceneObject): ExactShape | null {
  if (NEVER.has(o.kind)) return null;
  const shape = build(o);
  if ("reason" in shape) return shape;
  const checked = recipeOf(shape.recipe, "check", "check");
  return checked.success ? shape : { reason: `Its exact shape cannot be built: ${checked.error.issues[0].message}` };
}

export interface ExactRig { composition: NativeComposition | null; /** Object ID by instance ID. */ objects: Record<string, string>; missing: { id: string; name: string; reason: string }[] }
/**
 * Every visible component as a native composition the take compiler accepts,
 * and each one that would stop a final render, with the reason. Pieces of the
 * same shape share one definition.
 */
export function exactRig(scene: Pick<Scene, "id" | "objects">, isComponent: (o: SceneObject) => boolean): ExactRig {
  const definitions = new Map<string, NativeRecipe>(), instances: NativeComposition["instances"] = [], objects: ExactRig["objects"] = {}, missing: ExactRig["missing"] = [];
  let triangles = 0;
  for (const o of scene.objects) {
    if (!o.visible || !isComponent(o)) continue;
    const shape = exactShape(o);
    if (!shape) continue;
    if ("reason" in shape) { if (!o.asset) missing.push({ id: o.id, name: o.name, reason: shape.reason }); continue; }
    const key = canonicalNativeJson(shape.recipe), known = definitions.has(key), id = `piece-${instances.length + 1}`, vector = (v: Vec3): [number, number, number] => [v.x, v.y, v.z];
    const more = known || !isProductionKind(shape.recipe.kind) ? 0 : productionTriangles(shape.recipe as ProductionRecipe);
    if (instances.length >= 256 || (!known && definitions.size >= 64) || triangles + more > MOST_TRIANGLES) {
      missing.push({ id: o.id, name: o.name, reason: "The scene has more exact shapes than one render can hold" });
      continue;
    }
    triangles += more;
    if (!known) definitions.set(key, recipeOf(shape.recipe, `shape-${definitions.size + 1}`, shape.recipe.kind.replace(/_/g, " ")).data!);
    instances.push({ id, definitionId: definitions.get(key)!.id, parentId: null, position: vector(shape.position), rotation: vector(shape.rotation), locked: false, materialOverrides: {} });
    objects[id] = o.id;
  }
  return { composition: instances.length ? { version: 1, units: "m", id: "equipment", revision: 0, definitions: Array.from(definitions.values()), instances } : null, objects, missing };
}
