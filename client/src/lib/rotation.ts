/**
 * Euler angles in degrees, three.js "ZYX" order (Rz · Ry · Rx), as scenes store them.
 *
 * Every Tait-Bryan rotation has a second angle triple, (x ± 180, 180 − y, z ± 180).
 * three.js picks the one with |y| ≤ 90, so a plain turn past 90° about the
 * vertical axis comes back as { x: 180, y: 180 − yaw, z: 180 }. That renders the
 * same but reads as a flipped object with the wrong yaw in the inspector. Return
 * whichever triple tilts less, wrapped to (−180, 180].
 */
export function canonicalRotation(r: { x: number; y: number; z: number }) {
  const wrap = (a: number) => {
    const w = ((((a + 180) % 360) + 360) % 360) - 180;
    return w === -180 ? 180 : w;
  };
  const a = { x: wrap(r.x), y: wrap(r.y), z: wrap(r.z) };
  const b = { x: wrap(r.x + 180), y: wrap(180 - r.y), z: wrap(r.z + 180) };
  const tilt = (t: typeof a) => Math.abs(t.x) + Math.abs(t.z);
  const pick = tilt(b) < tilt(a) - 1e-9 ? b : a;
  // Floating-point residue from the decomposition (e.g. 3e-15) reads as noise.
  const clean = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v);
  return { x: clean(pick.x), y: clean(pick.y), z: clean(pick.z) };
}
