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
// is a visual-only splat whose box is the scene footprint, not a solid.
const nonSolid = new Set([
  "world",
  "opening",
  "figure",
  "camera",
  "fixture",
  "lighting_position",
  "seating_block",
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
/**
 * One walk-mode step for a capsule standing at feet position p: try the
 * horizontal move, step up onto anything no higher than stepHeight, and
 * refuse the move if a taller collider is in the way.
 */
export function stepCapsule(
  p: Vec3,
  move: { x: number; z: number },
  list: Collider[],
  m: { capsuleRadius: number; capsuleHeight: number; stepHeight: number },
): Vec3 {
  const next = { x: p.x + move.x, z: p.z + move.z };
  let ground = 0;
  for (const c of list) {
    const box = boxOf(c);
    if (
      next.x + m.capsuleRadius <= box.min.x ||
      next.x - m.capsuleRadius >= box.max.x ||
      next.z + m.capsuleRadius <= box.min.z ||
      next.z - m.capsuleRadius >= box.max.z
    )
      continue;
    if (box.min.y >= p.y + m.capsuleHeight) continue;
    const top = surfaceHeight(c, next.x, next.z) ?? box.max.y;
    if (top - p.y > m.stepHeight + 1e-9) return p;
    ground = Math.max(ground, top);
  }
  return { x: next.x, y: ground, z: next.z };
}
