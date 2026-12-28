// Collision meshes for the games lens (#17) and the Engine pack (#20).
// No DOM and no three.js: compiles under tsconfig.worker.json.
import type { SceneObject } from "../../scene";
import { add, boxOf, rotate, type Vec3 } from "../geometry";
import { doorCuts, wallPieces } from "./doorways";

export interface Collider {
  objectId: string;
  shape: "box" | "wedge";
  position: Vec3;
  rotation: Vec3;
  size: SceneObject["size"];
  /** True when derived from a generated object's measured box. */
  visualOnly: boolean;
}
// Openings are holes (a door also cuts its wall, see doorways.ts), figures are scale references, lens objects
// (cameras, fixtures, seats, bars) are not level geometry, and a world (#12)
// is a visual-only splat whose box is the scene footprint, not a solid. Equipment
// that only marks a place (MARK_EQUIPMENT) has no body. Written out: the Blender
// check (scripts/receiving/check_blender.py) has the same list and reads this one.
const nonSolid = new Set([
  "world",
  "opening",
  "figure",
  "camera",
  "fixture",
  "lighting_position",
  "seating_block",
  "rigging_point",
  "cable",
  "standing_area",
]);
/**
 * One collider per solid primitive, from kind and size. A ramp is a wedge
 * rising along its local +Z; a stair is its enclosing box (its params belong
 * to #7). A generated object gets a box at its measured size, marked visual only.
 * A wall with doors is several boxes with one objectId, unless `cutDoors` is
 * off, which engine packages frozen before writer profile 2 rely on.
 */
export function colliders(objects: SceneObject[], cutDoors = true): Collider[] {
  const cuts = cutDoors ? doorCuts(objects).walls : null;
  return objects
    .filter((o) => o.visible && !nonSolid.has(o.kind))
    .flatMap((o) => {
      const whole: Collider = {
        objectId: o.id,
        shape: o.kind === "ramp" ? "wedge" : "box",
        position: o.position,
        rotation: o.rotation,
        size: o.size,
        visualOnly: o.provenance === "visual only" || o.asset !== null,
      };
      const cut = cuts?.get(o.id);
      if (!cut) return [whole];
      return wallPieces(cut).map((r) => {
        const s = (r.s0 + r.s1) / 2, y = (r.y0 + r.y1) / 2, length = r.s1 - r.s0, height = r.y1 - r.y0;
        return {
          ...whole,
          position: add(o.position, rotate(cut.along === "x" ? { x: s, y, z: 0 } : { x: 0, y, z: s }, o.rotation)),
          size: cut.along === "x" ? { width: length, depth: o.size.depth, height } : { width: o.size.width, depth: length, height },
        };
      });
    });
}
/** Height of a collider's top at a plan point, or null if the point is outside. */
export function surfaceHeight(c: Collider, x: number, z: number): number | null {
  const local = rotate(
    { x: x - c.position.x, y: 0, z: z - c.position.z },
    { x: 0, y: -c.rotation.y, z: 0 },
  );
  if (Math.abs(local.x) > c.size.width / 2 || Math.abs(local.z) > c.size.depth / 2) return null;
  const base = c.position.y - c.size.height / 2;
  if (c.shape === "wedge")
    return base + c.size.height * ((local.z + c.size.depth / 2) / c.size.depth);
  return base + c.size.height;
}
/** The largest gap between two checked positions of one move, in metres. */
const SWEEP_SPACING = 0.1;

/** Top of a collider nearest to a plan point, so a ramp's low edge counts as low before the centre is over it. */
function nearestTop(c: Collider, x: number, z: number): number {
  const top = c.position.y + c.size.height / 2;
  if (c.shape !== "wedge") return top;
  const local = rotate({ x: x - c.position.x, y: 0, z: z - c.position.z }, { x: 0, y: -c.rotation.y, z: 0 });
  const along = Math.min(1, Math.max(0, local.z / c.size.depth + 0.5));
  return top - c.size.height * (1 - along);
}

interface Footprint { min: Vec3; max: Vec3; local: (x: number, z: number) => { x: number; z: number } }
/**
 * What a collider covers on plan, and a map into the frame that is measured in.
 * A collider turned only about the vertical is measured in its own frame, so a
 * wall at 45° blocks its own thickness and not the square around it. One tilted
 * out of plumb keeps its enclosing box.
 */
function footprintOf(c: Collider): Footprint {
  const box = boxOf(c);
  if (c.rotation.x !== 0 || c.rotation.z !== 0 || c.rotation.y === 0) return { ...box, local: (x, z) => ({ x, z }) };
  const w = c.size.width / 2, d = c.size.depth / 2;
  return {
    min: { x: -w, y: box.min.y, z: -d }, max: { x: w, y: box.max.y, z: d },
    local: (x, z) => rotate({ x: x - c.position.x, y: 0, z: z - c.position.z }, { x: 0, y: -c.rotation.y, z: 0 }),
  };
}

/**
 * Where along a move (0 to 1, ending in 1) to check the capsule. One check
 * falls strictly between every two moments at which it starts or stops
 * overlapping a collider, so no wall is thin enough, and no move long enough,
 * to be stepped over. Even spacing follows ramps between those moments.
 */
function sweepTimes(p: Vec3, move: { x: number; z: number }, boxes: Footprint[], radius: number): number[] {
  const edges = [0, 1];
  for (const box of boxes) {
    let from = 0,
      to = 1;
    const start = box.local(p.x, p.z), end = box.local(p.x + move.x, p.z + move.z);
    for (const [at, by, lo, hi] of [
      [start.x, end.x - start.x, box.min.x - radius, box.max.x + radius],
      [start.z, end.z - start.z, box.min.z - radius, box.max.z + radius],
    ]) {
      if (by === 0) {
        if (at <= lo || at >= hi) to = -1;
        continue;
      }
      const a = (lo - at) / by,
        b = (hi - at) / by;
      from = Math.max(from, Math.min(a, b));
      to = Math.min(to, Math.max(a, b));
    }
    if (from < to) edges.push(from, to);
  }
  edges.sort((a, b) => a - b);
  const times: number[] = [];
  const spacing = SWEEP_SPACING / Math.hypot(move.x, move.z);
  for (let i = 1; i < edges.length; i++) {
    const gap = edges[i] - edges[i - 1];
    if (gap <= 0) continue;
    const n = Math.max(1, Math.ceil(gap / spacing));
    for (let k = 0; k < n; k++) times.push(edges[i - 1] + (gap * (k + 0.5)) / n);
  }
  times.push(1);
  return times;
}

/**
 * One walk-mode step for a capsule standing at feet position p: sweep the
 * horizontal move, step up onto anything no higher than stepHeight, and
 * refuse the whole move if a taller collider is anywhere along it.
 */
export function stepCapsule(
  p: Vec3,
  move: { x: number; z: number },
  list: Collider[],
  m: { capsuleRadius: number; capsuleHeight: number; stepHeight: number },
): Vec3 {
  const r = m.capsuleRadius;
  const boxes = list.map(footprintOf);
  let at = p;
  for (const t of sweepTimes(p, move, boxes, r)) {
    const x = p.x + move.x * t,
      z = p.z + move.z * t;
    let ground = 0;
    for (let i = 0; i < list.length; i++) {
      const box = boxes[i], on = box.local(x, z);
      // Rounding can turn touching into an overlap of about 1e-16 m, which would hold the player against the wall.
      const reach = r - 1e-9;
      if (on.x + reach <= box.min.x || on.x - reach >= box.max.x || on.z + reach <= box.min.z || on.z - reach >= box.max.z) continue;
      if (box.min.y >= at.y + m.capsuleHeight) continue;
      const top = list[i].shape === "wedge" ? nearestTop(list[i], x, z) : box.max.y;
      if (top - at.y > m.stepHeight + 1e-9) return p;
      ground = Math.max(ground, top);
    }
    at = { x, y: ground, z };
  }
  return at;
}
