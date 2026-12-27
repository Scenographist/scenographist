/** A second one of a basic shape, beside the first: one `add`, saved and undone like any other edit. */
import { blockoutKinds, blockoutSettings, boxesOverlap, objectBox, outsideBounds, type Box, type Scene, type SceneObject, type SceneOp } from "@shared/scene";

const BASIC = new Set<string>(["box", ...blockoutKinds]);
/** How far apart the two stand, in metres; closer where there is no room for that. */
const GAPS = [0.5, 0.1];

const at = (box: Box, x: number, z: number): Box => ({ min: { ...box.min, x: box.min.x + x, z: box.min.z + z }, max: { ...box.max, x: box.max.x + x, z: box.max.z + z } });

/** How far to move the copy, to the nearest place that is free and inside the room. An opening stays in its wall. */
function freePlace(scene: Scene, object: SceneObject) {
  const box = objectBox(object), others = scene.objects.filter((o) => o.kind !== "part");
  // What it stands in or on already, as a volume around it, is not in the way.
  const inTheWay = others.map((o) => ({ o, box: objectBox(o) })).filter(({ o, box: other }) => o.id === object.id || !boxesOverlap(other, box)).map((other) => other.box);
  const parent = object.kind === "opening" ? others.find((o) => o.id === object.parentId) : undefined, wall = parent && objectBox(parent);
  const inWall = (b: Box) => !wall || (["x", "y", "z"] as const).every((k) => b.min[k] >= Math.min(wall.min[k], box.min[k]) - 1e-7 && b.max[k] <= Math.max(wall.max[k], box.max[k]) + 1e-7);
  for (const gap of GAPS) {
    const dx = box.max.x - box.min.x + gap, dz = box.max.z - box.min.z + gap;
    for (let n = 1; n * dx <= scene.bounds.width || n * dz <= scene.bounds.depth; n++)
      for (const [x, z] of [[n * dx, 0], [-n * dx, 0], [0, n * dz], [0, -n * dz]]) {
        const place = at(box, x, z);
        if (!outsideBounds(place, scene.bounds) && inWall(place) && !inTheWay.some((other) => boxesOverlap(other, place))) return { x, z };
      }
  }
  return null;
}

/** Only what is all in the object itself: no model, no parts or children, and nothing that a lock keeps in place, as
 * the lock would refuse the undo as well. */
export function canDuplicate(scene: Scene, object: SceneObject) {
  return BASIC.has(object.kind) && !object.asset && !object.locked && !blockoutSettings(scene).structureLocked
    && !scene.objects.some((o) => o.parentId === object.id)
    // Outside its wall an opening would open nothing.
    && (object.kind !== "opening" || !!freePlace(scene, object));
}

/** "Bench" is followed by "Bench 2", and "Column 3" by the next number that is free. */
export function nextName(name: string, taken: string[]) {
  const [, base, number] = /^([^]*?)(?:\s+(\d{1,4}))?$/.exec(name)!, used = new Set(taken.map((n) => n.toLowerCase()));
  let n = number ? Number(number) + 1 : 2;
  const next = () => `${base.slice(0, 190)} ${n}`;
  while (used.has(next().toLowerCase())) n++;
  return next();
}

export function duplicateOp(scene: Scene, object: SceneObject): Extract<SceneOp, { type: "add" }> {
  // In a room with no place left it is asked for beside the original all the same: the refusal says why.
  const { x, z } = freePlace(scene, object) ?? { x: object.size.width + GAPS[0], z: 0 };
  const { provenance: _, ...copy } = structuredClone(object);
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  return { type: "add", object: { ...copy, id: `object-${crypto.randomUUID()}`, name: nextName(object.name, scene.objects.map((o) => o.name)),
    position: { x: round(object.position.x + x), y: object.position.y, z: round(object.position.z + z) } } };
}
