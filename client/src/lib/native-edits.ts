/**
 * Pure edits of a saved native composition (#379): linked copies, groups and a
 * change of the size they share. Each returns the next whole composition, one
 * revision on. The server decides whether it may be saved.
 */
import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from "three";
import { composeNativeWorld, type NativeComposition } from "@shared/native/composition";
import type { NativeRecipe } from "@shared/native/recipe";
import { canonicalRotation } from "./rotation";

export type NativeInstance = NativeComposition["instances"][number];
export type Dimensions = Partial<Record<"width" | "height" | "depth" | "openingWidth" | "openingHeight" | "folds" | "thickness" | "topThickness" | "legSize" | "rows" | "seatsPerRow" | "rise" | "columns" | "arc", number>>;
export type Placement = Pick<NativeInstance, "position" | "rotation">;

const next = (saved: NativeComposition, change: Partial<NativeComposition>): NativeComposition =>
  ({ ...saved, ...change, revision: saved.revision + 1 });
const find = (saved: NativeComposition, id: string) => saved.instances.find((item) => item.id === id);

/** The instances that share this one's definition, itself included. */
export function linkedCopies(saved: NativeComposition, instance: NativeInstance) {
  return instance.definitionId === null ? [instance] : saved.instances.filter((item) => item.definitionId === instance.definitionId);
}

/** The instance and everything placed inside it, parents first. */
export function withChildren(saved: NativeComposition, id: string): NativeInstance[] {
  const out = saved.instances.filter((item) => item.id === id);
  for (let i = 0; i < out.length; i++) out.push(...saved.instances.filter((item) => item.parentId === out[i].id));
  return out;
}

/** A part edit belongs to a feature of one definition, so a copy that has some cannot be given its own definition. */
export const hasPartEdits = (instance: NativeInstance) =>
  Object.keys(instance.materialOverrides).length + Object.keys(instance.partEdits ?? {}).length > 0;

/** Resize for every linked copy, or give this copy its own definition. Null when it no longer exists. */
export function resizeShared(
  saved: NativeComposition,
  id: string,
  dimensions: Dimensions,
  placement: Placement,
  scope: "all" | "one",
  newId: () => string,
): NativeComposition | null {
  const instance = find(saved, id);
  const recipe = saved.definitions.find((item) => item.id === instance?.definitionId);
  if (!instance || !recipe) return null;
  const own = scope === "one";
  const changed = { ...recipe, ...dimensions, ...(own ? { id: newId(), revision: 0 } : { revision: recipe.revision + 1 }) } as NativeRecipe;
  return next(saved, {
    definitions: own ? [...saved.definitions, changed] : saved.definitions.map((item) => (item.id === recipe.id ? changed : item)),
    instances: saved.instances.map((item) => (item.id === id ? { ...item, ...placement, definitionId: changed.id } : item)),
  });
}

/** A copy of the instance, with everything inside it, set `offset` metres along X. Definitions stay shared. */
export function duplicate(saved: NativeComposition, id: string, offset: number, newId: () => string) {
  const rows = withChildren(saved, id);
  const ids = new Map(rows.map((item) => [item.id, newId()]));
  const copies = rows.map((item, i): NativeInstance => {
    const copy = structuredClone(item);
    copy.id = ids.get(item.id)!;
    if (i > 0) copy.parentId = ids.get(item.parentId!)!;
    else copy.position = [item.position[0] + offset, item.position[1], item.position[2]];
    return copy;
  });
  return { composition: next(saved, { instances: [...saved.instances, ...copies] }), id: copies[0].id };
}

/** The same place in the world, written relative to another parent. */
function reparent(saved: NativeComposition, id: string, parentId: string | null): NativeInstance {
  const world = new Map(composeNativeWorld(saved).instances.map((item) => [item.id, new Matrix4().fromArray(item.worldMatrix)]));
  const local = world.get(id)!.clone();
  if (parentId !== null) local.premultiply(world.get(parentId)!.clone().invert());
  const position = new Vector3(), turn = new Quaternion();
  local.decompose(position, turn, new Vector3());
  const euler = new Euler().setFromQuaternion(turn, "ZYX");
  const item = find(saved, id)!;
  const [x, y, z] = item.rotation;
  const rotation = canonicalRotation(
    { x: MathUtils.radToDeg(euler.x), y: MathUtils.radToDeg(euler.y), z: MathUtils.radToDeg(euler.z) },
    { x, y, z },
  );
  // Residue from the matrix product, far below a nanometre near the origin.
  const clean = (n: number) => Math.round(n * 1e10) / 1e10 || 0;
  return { ...item, parentId, position: [clean(position.x), clean(position.y), clean(position.z)], rotation: [rotation.x, rotation.y, rotation.z] };
}

/** Put `id` in the group `target`, or make a group of the two where `target` stands. Nothing moves in the world. */
export function groupWith(saved: NativeComposition, id: string, target: string, newId: () => string) {
  const other = find(saved, target)!;
  let world = saved, group = target;
  if (other.definitionId !== null) {
    group = newId();
    const holder: NativeInstance = {
      id: group, definitionId: null, parentId: other.parentId, position: other.position, rotation: [0, 0, 0], locked: false, materialOverrides: {},
    };
    world = {
      ...saved,
      instances: [...saved.instances.map((item) => (item.id === target ? { ...item, parentId: group, position: [0, 0, 0] as NativeInstance["position"] } : item)), holder],
    };
  }
  const moved = reparent(world, id, group);
  return { composition: next(saved, { instances: world.instances.map((item) => (item.id === id ? moved : item)) }), id: group };
}

/** Take `id` out of its group without moving it. A group left empty goes too. */
export function ungroup(saved: NativeComposition, id: string) {
  const group = find(saved, find(saved, id)!.parentId!)!;
  const moved = reparent(saved, id, group.parentId);
  const instances = saved.instances.map((item) => (item.id === id ? moved : item));
  const empty = group.definitionId === null && !instances.some((item) => item.parentId === group.id);
  return next(saved, { instances: empty ? instances.filter((item) => item.id !== group.id) : instances });
}

/** Take a piece out with everything inside it, any group left empty, and the shapes nothing uses any more. */
export function removePiece(saved: NativeComposition, id: string) {
  const gone = new Set(withChildren(saved, id).map((item) => item.id));
  let parent = find(saved, id)?.parentId ?? null;
  while (parent && !saved.instances.some((item) => item.parentId === parent && !gone.has(item.id))) {
    gone.add(parent);
    parent = find(saved, parent)?.parentId ?? null;
  }
  const instances = saved.instances.filter((item) => !gone.has(item.id));
  return next(saved, { instances, definitions: saved.definitions.filter((definition) => instances.some((item) => item.definitionId === definition.id)) });
}
