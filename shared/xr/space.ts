/**
 * X1 (#384) / X2 (#385): world-space maths shared by VR navigation and AR calibration.
 *
 * Scene and XR spaces share one convention: metres, right-handed, +Y up, -Z
 * "north" on the plan. A rig is the world pose of the XR reference space
 * origin: a yaw about +Y plus a translation. Pure functions only; nothing here
 * touches a device.
 */

export interface Vec3 { x: number; y: number; z: number }
export interface Rig { position: Vec3; yaw: number }

export const vec = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
export const add = (a: Vec3, b: Vec3): Vec3 => vec(a.x + b.x, a.y + b.y, a.z + b.z);
export const sub = (a: Vec3, b: Vec3): Vec3 => vec(a.x - b.x, a.y - b.y, a.z - b.z);
export const length = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
export const distance = (a: Vec3, b: Vec3) => length(sub(a, b));
export const horizontal = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z);

/** Rotate about +Y by `yaw` radians (counter-clockwise seen from above, as three.js and WebXR). */
export function rotateY(p: Vec3, yaw: number): Vec3 {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return vec(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
}
/** Wrap an angle to (-π, π]. */
export function wrapAngle(a: number) {
  const t = Math.atan2(Math.sin(a), Math.cos(a));
  return t === -Math.PI ? Math.PI : t;
}

/** A point in the reference space, placed in the world by the rig. */
export const toWorld = (rig: Rig, local: Vec3): Vec3 => add(rig.position, rotateY(local, rig.yaw));
/** A world point, seen from the reference space. */
export const toLocal = (rig: Rig, world: Vec3): Vec3 => rotateY(sub(world, rig.position), -rig.yaw);

/** Yaw (about +Y) of a direction, with yaw 0 looking down -Z. */
export function yawOf(dir: Vec3) { return Math.atan2(-dir.x, -dir.z); }

/** The three axes of a pose with the given yaw, in world space. */
export function axes(yaw: number) {
  return { right: rotateY(vec(1, 0, 0), yaw), up: vec(0, 1, 0), forward: rotateY(vec(0, 0, -1), yaw) };
}

export const round = (n: number, places = 9) => { const f = 10 ** places; const r = Math.round(n * f) / f; return Object.is(r, -0) ? 0 : r; };
export const roundVec = (v: Vec3, places = 9): Vec3 => vec(round(v.x, places), round(v.y, places), round(v.z, places));
