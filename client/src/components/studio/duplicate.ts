/** A second one of a basic shape, beside the first: one `add`, saved and undone like any other edit. */
import { blockoutKinds, blockoutSettings, boxesOverlap, objectBox, outsideBounds, type Box, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { uuid } from "@/lib/uuid";

const BASIC = new Set<string>(["box", ...blockoutKinds]);
/** How far apart the two stand, in metres; closer where there is no room for that. */
const GAPS = [0.5, 0.1];

const at = (box: Box, x: number, z: number): Box => ({ min: { ...box.min, x: box.min.x + x, z: box.min.z + z }, max: { ...box.max, x: box.max.x + x, z: box.max.z + z } });

/** The way a wall runs along the floor, in degrees from the room's width, either end first: -90 up to 90. */
const runs = ({ rotation, size }: SceneObject) => (((rotation.y + (size.depth > size.width ? 180 : 90)) % 180) + 180) % 180 - 90;

/** What stands around other things, or is a hole in them, takes no place on the floor. */
const HOLLOW = new Set(["volume", "opening", "world"]);
/** The places n steps out, on the whole floor around the middle, the nearest first. */
const ring = (n: number, dx: number, dz: number) => {
  const side = Array.from({ length: 2 * n + 1 }, (_, i) => i - n);
  return side.flatMap((i) => side.filter((j) => Math.max(Math.abs(i), Math.abs(j)) === n).map((j) => [i * dx, j * dz])).sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
};
const RINGS = 60;

/** Where no step of the rings fits: the place nearest to the middle, against the room's edges or what stands there.
 * If there is a free place at all, one of these is. A millimetre is left, so that rounding makes no overlap. */
function tightPlace(box: Box, inTheWay: Box[], bounds: Scene["bounds"]) {
  for (const gap of [0.1, 0.001]) {
    const stops = (axis: "x" | "z", among: Box[]) => {
      const half = (box.max[axis] - box.min[axis]) / 2, end = Math.max(0, (axis === "x" ? bounds.width : bounds.depth) / 2 - half - gap);
      return Array.from(new Set([0, end, -end, ...among.flatMap((o) => [o.min[axis] - half - gap, o.max[axis] + half + gap])])).filter((v) => Math.abs(v) <= end).sort((a, b) => Math.abs(a) - Math.abs(b));
    };
    let best: { x: number; z: number } | null = null;
    for (const x of stops("x", inTheWay)) {
      const strip = at(box, x, 0), beside = inTheWay.filter((o) => boxesOverlap(o, { min: { ...strip.min, z: -Infinity }, max: { ...strip.max, z: Infinity } }));
      const z = stops("z", beside).find((z) => !beside.some((o) => boxesOverlap(o, at(box, x, z))));
      if (z !== undefined && (!best || Math.hypot(x, z) < Math.hypot(best.x, best.z))) best = { x, z };
    }
    if (best) return best;
  }
  return null;
}

/** How far to move the copy, to the nearest place that is free and inside the room. An opening stays in its wall.
 * `fresh`: a new object in the middle, which may stay where it is, and has nothing it stands in already. */
export function freePlace(scene: Scene, object: SceneObject, fresh = false) {
  const others = scene.objects.filter((o) => o.kind !== "part"), wall = object.kind === "opening" ? others.find((o) => o.id === object.parentId) : undefined;
  // Along a wall that leans there is no level way to go.
  if (wall && [wall, object].some((o) => o.rotation.x || o.rotation.z)) return null;
  // A wall is measured along itself, as if it ran along the room's width: the box around a turned one is far larger than it.
  const turn = wall ? runs(wall) : 0, c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180);
  const boxOf = (o: SceneObject) => objectBox({ ...o, position: { ...o.position, x: o.position.x * c - o.position.z * s, z: o.position.x * s + o.position.z * c }, rotation: { ...o.rotation, y: o.rotation.y - turn } });
  const box = boxOf(object), along = wall && boxOf(wall), room = objectBox(object);
  // What it stands in or on already, as a volume around it, is not in the way.
  const inTheWay = others.map((o) => ({ o, box: boxOf(o) })).filter(({ o, box: other }) => fresh ? !HOLLOW.has(o.kind) : o.id === object.id || !boxesOverlap(other, box)).map((other) => other.box);
  const inWall = (b: Box) => !along || (b.min.x >= Math.min(along.min.x, box.min.x) - 1e-7 && b.max.x <= Math.max(along.max.x, box.max.x) + 1e-7);
  const far = Math.hypot(scene.bounds.width, scene.bounds.depth);
  for (const gap of GAPS) {
    const dx = box.max.x - box.min.x + gap, dz = box.max.z - box.min.z + gap;
    for (let n = fresh ? 0 : 1; n * Math.min(dx, dz) <= far && (!fresh || n <= RINGS); n++)
      for (const [x, z] of fresh ? ring(n, dx, dz) : wall ? [[n * dx, 0], [-n * dx, 0]] : [[n * dx, 0], [-n * dx, 0], [0, n * dz], [0, -n * dz]]) {
        const place = at(box, x, z), moved = { x: x * c + z * s, z: z * c - x * s };
        if (!outsideBounds(at(room, moved.x, moved.z), scene.bounds) && inWall(place) && !inTheWay.some((other) => boxesOverlap(other, place))) return moved;
      }
  }
  return fresh ? tightPlace(box, inTheWay, scene.bounds) : null;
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
  return { type: "add", object: { ...copy, id: `object-${uuid()}`, name: nextName(object.name, scene.objects.map((o) => o.name)),
    position: { x: round(object.position.x + x), y: object.position.y, z: round(object.position.z + z) } } };
}
