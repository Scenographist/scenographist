/**
 * Components of a frozen revision, and what changed between two (#572).
 *
 * The furniture schedule merges matching items into one row with a quantity, so
 * changing one of five matching finishes turns "5 × chair" into "4 × chair" and
 * "1 × chair": two rows, neither with the identity of the first. Costing needs
 * the opposite: five components that keep their identity, four of them
 * untouched. Here each object that is bought, hired or built is one component,
 * keyed by its object id: furniture, structure and equipment.
 *
 * This holds no prices. An estimate can key its lines by `id` and reprice only
 * the changed ones.
 */
import { TYPED_EQUIPMENT } from "./equipment/kinds";
import { cableRuns } from "./equipment/rigging";
import { effectiveMaterialKey, paletteOf, type Scene, type SceneObject } from "./scene";
import { isFurniture, isRoom, isWall } from "./lens/arch/plan";
import { objectParts } from "./part-tree";

export interface ComponentFinish {
  /** Null for the object itself, or the part that carries its own finish. */
  partId: string | null;
  key: string | null;
  name: string | null;
  /** The palette entry's surface, so recolouring a finish counts as a change. */
  surface: { color: string; roughness: number; metalness: number } | null;
}
export type ComponentCategory = "furniture" | "structure" | "equipment";
export type SpecValue = string | number;
export interface Component {
  id: string;
  category: ComponentCategory;
  item: string;
  size: SceneObject["size"];
  asset: string | null;
  finishes: ComponentFinish[];
  provenance: SceneObject["provenance"];
  /** What makes it another product at the same size, from `COMPONENT_SPEC`. Empty when nothing does. */
  spec: Record<string, SpecValue>;
}
export interface Revision { takeId: string; scene: Scene }
export type ComponentField = "item" | "category" | "size" | "asset" | "finish" | "spec" | "provenance";
export interface ComponentLine {
  id: string;
  change: "preserved" | "changed" | "added" | "removed";
  fields: ComponentField[];
  before: Component | null;
  after: Component | null;
  /** The frozen take and object each side was read from. */
  source: { before: { takeId: string; objectId: string } | null; after: { takeId: string; objectId: string } | null };
}
export interface RevisionDelta {
  version: "revision-components/v2";
  sceneId: string;
  from: { takeId: string; revision: number };
  to: { takeId: string; revision: number };
  counts: Record<ComponentLine["change"], number>;
  lines: ComponentLine[];
}

/**
 * The parameters of each kind that change what is bought, hired or built.
 * Where a fixture points, its patch and its purpose are not among them, as moving is not.
 * Lengths are in metres, angles in degrees. A CAD part is told by its recipe and
 * volume: an opening inside it leaves the outer size alone, and its other saved
 * fields name one save, so they change when nothing was altered. A cable's
 * length is `measured` from its ends, as the cable schedule gives it: it is
 * not a setting, and its box does not hold it.
 */
export const COMPONENT_SPEC: Record<string, Partial<Record<string, { label: string; unit?: "m" | "°" | "mm" | "m³" | "digest" | "lm" | "K"; measured?: true }>>> = {
  "native-cad": { recipeSha256: { label: "Recipe", unit: "digest" }, volumeM3: { label: "Volume", unit: "m³" } },
  platform: { deckThickness: { label: "Deck", unit: "m" } },
  stair: { riser: { label: "Riser", unit: "m" }, going: { label: "Going", unit: "m" } },
  stepped_platform: { steps: { label: "Steps" }, treadDepth: { label: "Tread", unit: "m" }, riserHeight: { label: "Riser", unit: "m" }, thickness: { label: "Board", unit: "m" } },
  opening: { type: { label: "Type" }, hinge: { label: "Hinge" }, swing: { label: "Swing" } },
  fixture: { type: { label: "Type" }, mode: { label: "Mode" }, beamAngle: { label: "Beam", unit: "°" }, colour: { label: "Colour" }, lumens: { label: "Output", unit: "lm" }, fieldAngle: { label: "Field", unit: "°" }, colourTemperature: { label: "Colour temperature", unit: "K" }, gobo: { label: "Gobo" } },
  lighting_position: { type: { label: "Type" }, length: { label: "Length", unit: "m" } },
  masking: { type: { label: "Type" } },
  led_wall: { radius: { label: "Radius", unit: "m" }, arc: { label: "Arc", unit: "°" } },
  loudspeaker: { type: { label: "Type" }, horizontalAngle: { label: "Across", unit: "°" }, verticalAngle: { label: "Up and down", unit: "°" } },
  projector: { throwMin: { label: "Shortest throw" }, throwMax: { label: "Longest throw" }, pixelsWide: { label: "Pixels wide" }, pixelsHigh: { label: "Pixels high" }, lumens: { label: "Lumens" } },
  truss: { type: { label: "Type" }, section: { label: "Section" } },
  hoist: { type: { label: "Type" } },
  distribution: { type: { label: "Type" }, outlets: { label: "Outlets" } },
  cable: { type: { label: "Type" }, length: { label: "Length", unit: "m", measured: true } },
  standing_area: { density: { label: "People a square metre" }, eyeHeight: { label: "Eye height", unit: "m" } },
  led_screen: { cabinetWidth: { label: "Cabinet width", unit: "m" }, cabinetHeight: { label: "Cabinet height", unit: "m" }, pixelsWide: { label: "Cabinet pixels wide" }, pixelsHigh: { label: "Cabinet pixels high" } },
  projection_surface: { type: { label: "Type" }, projection: { label: "Projection" } },
  camera: { sensorFormat: { label: "Sensor" }, focalLength: { label: "Lens", unit: "mm" } },
  seating_block: { rows: { label: "Rows" }, seatsPerRow: { label: "Seats a row" }, rowSpacing: { label: "Row spacing", unit: "m" }, seatSpacing: { label: "Seat spacing", unit: "m" }, risePerRow: { label: "Rise a row", unit: "m" } },
};
const structure = new Set(["wall", "platform", "stepped_platform", "stair", "ramp", "column", "opening"]);
const equipment = new Set<string>(["fixture", "lighting_position", "masking", "led_wall", "camera", "seating_block", ...TYPED_EQUIPMENT]);

/** Null for what nobody buys or builds: a part (it belongs to its object), a massing volume, a room, a scale figure or a world. */
export function componentCategory(o: SceneObject): ComponentCategory | null {
  if (equipment.has(o.kind)) return "equipment";
  if (o.kind === "part" || o.kind === "world" || o.kind === "figure" || isRoom(o)) return null;
  if (structure.has(o.kind) || isWall(o)) return "structure";
  return isFurniture(o) ? "furniture" : null;
}

export function revisionComponents(scene: Scene): Component[] {
  const palette = new Map(paletteOf(scene)?.materials.map((m) => [m.id, m]));
  const finish = (o: SceneObject, partId: string | null): ComponentFinish => {
    const key = effectiveMaterialKey(scene, o), entry = key === null ? undefined : palette.get(key);
    return {
      partId, key, name: entry?.name ?? key,
      surface: entry ? { color: entry.color.toLowerCase(), roughness: entry.roughness, metalness: entry.metalness } : null,
    };
  };
  // Hiding a cable does not change what is bought, so hidden ones are measured too. One without both ends has no length.
  const lengths = new Map(cableRuns({ objects: scene.objects.map((o) => (o.kind === "cable" ? { ...o, visible: true } : o)) })
    .flatMap((run) => (run.length === null ? [] : [[run.id, Number(run.length.toFixed(3))]])));
  const spec = (o: SceneObject) => Object.fromEntries(Object.entries(COMPONENT_SPEC[o.kind] ?? {}).flatMap(([k, what]) => {
    const value = what?.measured ? lengths.get(o.id) : o.params[k];
    return value === undefined || value === null ? [] : [[k, value as SpecValue]];
  }));
  const listed = scene.objects.flatMap((o) => { const category = componentCategory(o); return category ? [{ o, category }] : []; });
  return listed.map(({ o, category }) => ({
    id: o.id, category, spec: spec(o), item: o.name, size: { ...o.size }, asset: o.asset, provenance: o.provenance,
    finishes: [finish(o, null), ...objectParts(scene.objects, o.id).map((part) => finish(part, part.id)).sort((a, b) => (a.partId! < b.partId! ? -1 : 1))],
  }));
}

function changedFields(a: Component, b: Component): ComponentField[] {
  const out: ComponentField[] = [];
  if (a.item !== b.item) out.push("item");
  if (a.category !== b.category) out.push("category");
  if ((["width", "depth", "height"] as const).some((k) => a.size[k] !== b.size[k])) out.push("size");
  if (a.asset !== b.asset) out.push("asset");
  // Both sides are built above with one key order, so the text comparison is exact.
  if (JSON.stringify(a.finishes) !== JSON.stringify(b.finishes)) out.push("finish");
  if (JSON.stringify(a.spec) !== JSON.stringify(b.spec)) out.push("spec");
  if (a.provenance !== b.provenance) out.push("provenance");
  return out;
}

/** Component changes from frozen revision `a` to `b` of one scene. Moving an object is not a component change. */
export function revisionDelta(a: Revision, b: Revision): RevisionDelta {
  if (a.scene.id !== b.scene.id) throw new RangeError("Both revisions must belong to the same scene");
  const before = new Map(revisionComponents(a.scene).map((c) => [c.id, c]));
  const after = new Map(revisionComponents(b.scene).map((c) => [c.id, c]));
  const lines = Array.from(new Set([...Array.from(before.keys()), ...Array.from(after.keys())])).map((id): ComponentLine => {
    const x = before.get(id) ?? null, y = after.get(id) ?? null;
    const fields = x && y ? changedFields(x, y) : [];
    return {
      id, change: !x ? "added" : !y ? "removed" : fields.length ? "changed" : "preserved", fields, before: x, after: y,
      source: { before: x && { takeId: a.takeId, objectId: id }, after: y && { takeId: b.takeId, objectId: id } },
    };
  });
  const counts = { preserved: 0, changed: 0, added: 0, removed: 0 };
  for (const line of lines) counts[line.change]++;
  return {
    version: "revision-components/v2", sceneId: a.scene.id,
    from: { takeId: a.takeId, revision: a.scene.revision }, to: { takeId: b.takeId, revision: b.scene.revision }, counts, lines,
  };
}
