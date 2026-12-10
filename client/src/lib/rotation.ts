import * as THREE from "three";

/** Euler angles in degrees, three.js "ZYX" order (Rz · Ry · Rx), as scenes store them. */
export type Rotation = { x: number; y: number; z: number };

const wrap = (a: number) => {
  const w = ((((a + 180) % 360) + 360) % 360) - 180;
  return w === -180 ? 180 : w;
};
const quaternionOf = (r: Rotation) =>
  new THREE.Quaternion().setFromEuler(
    new THREE.Euler(THREE.MathUtils.degToRad(r.x), THREE.MathUtils.degToRad(r.y), THREE.MathUtils.degToRad(r.z), "ZYX"),
  );

/** The angle in degrees between two orientations (0 when they are the same rotation). */
export function rotationAngle(a: Rotation, b: Rotation) {
  const d = quaternionOf(a).invert().multiply(quaternionOf(b));
  return THREE.MathUtils.radToDeg(2 * Math.atan2(Math.hypot(d.x, d.y, d.z), Math.abs(d.w)));
}

/**
 * The angles to store for rotation `r`, written as close as possible to the
 * object's `previous` angles.
 *
 * A rotation has more than one angle triple: always (x ± 180, 180 − y, z ± 180),
 * and at y = ±90 any split of x and z with the same sum or difference. three.js
 * returns the one with |y| ≤ 90, so a plain turn past 90° about the vertical
 * read back as { x: 180, y: 180 − turn, z: 180 }, and an object stored at a
 * tilt could come back with its axes rewritten. Pick the triple nearest the
 * stored one (for an unrotated object, the plain turn), wrapped to (−180, 180].
 */
export function canonicalRotation(r: Rotation, previous: Rotation = { x: 0, y: 0, z: 0 }): Rotation {
  const candidates: Rotation[] = [
    { x: r.x, y: r.y, z: r.z },
    { x: r.x + 180, y: 180 - r.y, z: r.z + 180 },
  ];
  // Gimbal lock: keep the stored x and move the remainder into z.
  for (const c of candidates.slice()) for (const sign of [1, -1]) candidates.push({ x: previous.x, y: c.y, z: c.z + sign * (previous.x - c.x) });
  const distance = (c: Rotation) =>
    Math.abs(wrap(c.x - previous.x)) + Math.abs(wrap(c.y - previous.y)) + Math.abs(wrap(c.z - previous.z));
  let best: Rotation | undefined;
  for (const c of candidates) {
    const w = { x: wrap(c.x), y: wrap(c.y), z: wrap(c.z) };
    if (rotationAngle(w, r) > 1e-6) continue; // not the same rotation
    if (!best || distance(w) < distance(best) - 1e-9) best = w;
  }
  // Floating-point residue from the decomposition (e.g. 3e-15) reads as noise.
  const clean = (v: number) => (Math.abs(v) < 1e-9 ? 0 : Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : v);
  return { x: clean(best!.x), y: clean(best!.y), z: clean(best!.z) };
}
