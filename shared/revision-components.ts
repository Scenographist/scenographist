/**
 * Components of a frozen revision, and what changed between two (#572).
 *
 * The furniture schedule merges matching items into one row with a quantity, so
 * changing one of five matching finishes turns "5 × chair" into "4 × chair" and
 * "1 × chair": two rows, neither with the identity of the first. Costing needs
 * the opposite: five components that keep their identity, four of them
 * untouched. Here each scheduled object is one component, keyed by its object id.
 *
 * This holds no prices. An estimate can key its lines by `id` and reprice only
 * the changed ones.
 */
import { effectiveMaterialKey, paletteOf, type Scene, type SceneObject } from "./scene";
import { isFurniture } from "./lens/arch/plan";
import { objectParts } from "./part-tree";

export interface ComponentFinish {
  /** Null for the object itself, or the part that carries its own finish. */
  partId: string | null;
  key: string | null;
  name: string | null;
  /** The palette entry's surface, so recolouring a finish counts as a change. */
  surface: { color: string; roughness: number; metalness: number } | null;
}
export interface Component {
  id: string;
  item: string;
  size: SceneObject["size"];
  asset: string | null;
  finishes: ComponentFinish[];
  provenance: SceneObject["provenance"];
}
export interface Revision { takeId: string; scene: Scene }
export type ComponentField = "item" | "size" | "asset" | "finish" | "provenance";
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
  version: "revision-components/v1";
  sceneId: string;
  from: { takeId: string; revision: number };
  to: { takeId: string; revision: number };
  counts: Record<ComponentLine["change"], number>;
  lines: ComponentLine[];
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
  return scene.objects.filter((o) => o.kind !== "part" && isFurniture(o)).map((o) => ({
    id: o.id, item: o.name, size: { ...o.size }, asset: o.asset, provenance: o.provenance,
    finishes: [finish(o, null), ...objectParts(scene.objects, o.id).map((part) => finish(part, part.id)).sort((a, b) => (a.partId! < b.partId! ? -1 : 1))],
  }));
}

function changedFields(a: Component, b: Component): ComponentField[] {
  const out: ComponentField[] = [];
  if (a.item !== b.item) out.push("item");
  if ((["width", "depth", "height"] as const).some((k) => a.size[k] !== b.size[k])) out.push("size");
  if (a.asset !== b.asset) out.push("asset");
  // Both sides are built above with one key order, so the text comparison is exact.
  if (JSON.stringify(a.finishes) !== JSON.stringify(b.finishes)) out.push("finish");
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
    version: "revision-components/v1", sceneId: a.scene.id,
    from: { takeId: a.takeId, revision: a.scene.revision }, to: { takeId: b.takeId, revision: b.scene.revision }, counts, lines,
  };
}
