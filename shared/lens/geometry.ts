// Small vector helpers shared by the lens modules. Pure, no DOM, no three.js,
// so they compile under both TypeScript targets and run in the Workers pool.
import { objectBox, type Box, type SceneObject } from "../scene";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}
export interface Vec2 {
  x: number;
  z: number;
}
export const deg = (radians: number) => (radians * 180) / Math.PI;
export const rad = (degrees: number) => (degrees * Math.PI) / 180;
export const add = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.x + b.x,
  y: a.y + b.y,
  z: a.z + b.z,
});
export const sub = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z,
});
export const scale = (a: Vec3, s: number): Vec3 => ({
  x: a.x * s,
  y: a.y * s,
  z: a.z * s,
});
export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const length = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l ? scale(a, 1 / l) : { x: 0, y: 0, z: 0 };
};

/**
 * Rotate a vector by a scene rotation in degrees. Same convention as
 * objectBox in shared/scene.ts and the viewport's "ZYX" Euler: X is applied
 * first, then Y, then Z.
 */
export function rotate(v: Vec3, r: Vec3): Vec3 {
  let { x, y, z } = v;
  let c = Math.cos(rad(r.x)),
    s = Math.sin(rad(r.x));
  [y, z] = [y * c - z * s, y * s + z * c];
  c = Math.cos(rad(r.y));
  s = Math.sin(rad(r.y));
  [x, z] = [x * c + z * s, -x * s + z * c];
  c = Math.cos(rad(r.z));
  s = Math.sin(rad(r.z));
  [x, y] = [x * c - y * s, x * s + y * c];
  return { x, y, z };
}
/** Inverse of rotate: Z first, then Y, then X, each negated. */
export function unrotate(v: Vec3, r: Vec3): Vec3 {
  let { x, y, z } = v;
  let c = Math.cos(rad(-r.z)),
    s = Math.sin(rad(-r.z));
  [x, y] = [x * c - y * s, x * s + y * c];
  c = Math.cos(rad(-r.y));
  s = Math.sin(rad(-r.y));
  [x, z] = [x * c + z * s, -x * s + z * c];
  c = Math.cos(rad(-r.x));
  s = Math.sin(rad(-r.x));
  [y, z] = [y * c - z * s, y * s + z * c];
  return { x, y, z };
}

/** The point of an object's box that is nearest to `p`; `p` itself inside it. */
export function nearestOnBox(p: Vec3, o: Pick<SceneObject, "position" | "size" | "rotation">): Vec3 {
  const at = unrotate(sub(p, o.position), o.rotation), clamp = (v: number, half: number) => Math.min(half, Math.max(-half, v));
  return add(o.position, rotate({ x: clamp(at.x, o.size.width / 2), y: clamp(at.y, o.size.height / 2), z: clamp(at.z, o.size.depth / 2) }, o.rotation));
}

/**
 * Slab test of a segment from a to b against an oriented box (the object's
 * box in its own frame). Returns the entry fraction along the segment or null.
 */
export function segmentHitsObject(
  a: Vec3,
  b: Vec3,
  o: Pick<SceneObject, "position" | "size" | "rotation">,
  margin = 0,
): number | null {
  const la = unrotate(sub(a, o.position), o.rotation),
    lb = unrotate(sub(b, o.position), o.rotation);
  const half = {
    x: o.size.width / 2 - margin,
    y: o.size.height / 2 - margin,
    z: o.size.depth / 2 - margin,
  };
  let t0 = 0,
    t1 = 1;
  for (const k of ["x", "y", "z"] as const) {
    const d = lb[k] - la[k];
    if (Math.abs(d) < 1e-12) {
      if (la[k] < -half[k] || la[k] > half[k]) return null;
      continue;
    }
    let u = (-half[k] - la[k]) / d,
      v = (half[k] - la[k]) / d;
    if (u > v) [u, v] = [v, u];
    t0 = Math.max(t0, u);
    t1 = Math.min(t1, v);
    if (t0 > t1) return null;
  }
  return t0;
}

/** Plan footprint (XZ) corners of an object's box, rotation about Y only. */
export function footprint(
  o: Pick<SceneObject, "position" | "size" | "rotation">,
): Vec2[] {
  const w = o.size.width / 2,
    d = o.size.depth / 2;
  return [
    { x: -w, z: -d },
    { x: w, z: -d },
    { x: w, z: d },
    { x: -w, z: d },
  ].map((p) => {
    const r = rotate({ x: p.x, y: 0, z: p.z }, { x: 0, y: o.rotation.y, z: 0 });
    return { x: o.position.x + r.x, z: o.position.z + r.z };
  });
}
export function polygonArea(points: Vec2[]) {
  // Translation leaves area unchanged and avoids cancellation of large world
  // coordinate products when a small footprint is far from the scene origin.
  if (!points.length) return 0;
  const origin = points[0];
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    sum += (a.x - origin.x) * (b.z - origin.z) - (b.x - origin.x) * (a.z - origin.z);
  }
  return Math.abs(sum) / 2;
}
export function pointInPolygon(p: Vec2, poly: Vec2[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (
      a.z > p.z !== b.z > p.z &&
      p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x
    )
      inside = !inside;
  }
  return inside;
}
export function boxOf(o: Pick<SceneObject, "position" | "size" | "rotation">): Box {
  return objectBox(o);
}
/** Gap between two axis-aligned boxes along X/Z (0 when they touch or overlap). */
export function planGap(a: Box, b: Box) {
  const gx = Math.max(0, Math.max(a.min.x, b.min.x) - Math.min(a.max.x, b.max.x));
  const gz = Math.max(0, Math.max(a.min.z, b.min.z) - Math.min(a.max.z, b.max.z));
  return Math.hypot(gx, gz);
}

/**
 * Door or window for a #7 opening, which carries no flag of its own: a name
 * or role saying so wins; otherwise an opening whose sill (position.y minus
 * half its height) is above 0.3 m is a window. The 0.3 m line is this build's
 * choice, documented in docs/lenses.md.
 */
export const SILL_WINDOW_THRESHOLD = 0.3;
export function openingType(o: Pick<SceneObject, "params" | "name" | "role" | "position" | "size">): "door" | "window" {
  const flag = (o.params as { type?: unknown }).type;
  if (flag === "window" || flag === "door") return flag;
  const text = `${o.name} ${o.role}`;
  if (/window/i.test(text)) return "window";
  if (/\bdoor/i.test(text)) return "door";
  return o.position.y - o.size.height / 2 > SILL_WINDOW_THRESHOLD ? "window" : "door";
}
