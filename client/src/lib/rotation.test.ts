import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { canonicalRotation, rotationAngle, type Rotation } from "./rotation";

const rad = THREE.MathUtils.degToRad, deg = THREE.MathUtils.radToDeg;
const quat = (r: Rotation) => new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(r.x), rad(r.y), rad(r.z), "ZYX"));
/** What the viewport does on release: decompose the rendered quaternion as three.js does. */
const decompose = (q: THREE.Quaternion): Rotation => {
  const e = new THREE.Euler().setFromQuaternion(q, "ZYX");
  return { x: deg(e.x), y: deg(e.y), z: deg(e.z) };
};
/** A world-space gizmo turn of `angle` degrees about `axis`, applied to a stored rotation. */
const turn = (r: Rotation, axis: THREE.Vector3, angle: number) =>
  new THREE.Quaternion().setFromAxisAngle(axis, rad(angle)).multiply(quat(r));
const Y = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1);
const close = (a: Rotation, b: Rotation, digits = 6) => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
  expect(a.z).toBeCloseTo(b.z, digits);
};

const stored: Rotation[] = [
  { x: 0, y: 0, z: 0 }, { x: 0, y: 131.34, z: 0 }, { x: 0, y: -100, z: 0 }, { x: 0, y: 180, z: 0 }, { x: 0, y: -179.5, z: 0 },
  { x: 10, y: 40, z: -5 }, { x: 170, y: 20, z: -160 }, { x: -120, y: 60, z: 45 }, { x: 90, y: 0, z: 0 }, { x: 0, y: 0, z: -90 },
  { x: 180, y: 48.66, z: 180 }, { x: 30, y: 90, z: 0 }, { x: 0, y: -90, z: 25 }, { x: 15, y: 89.999, z: -15 }, { x: -45, y: 179.999, z: 45 },
];

describe("canonicalRotation", () => {
  it("reads a plain turn past 90° about the vertical as that turn, both ways round", () => {
    for (const yaw of [91, 131.34, 179, 179.9999, 180, -91, -100, -179.5]) {
      const raw = decompose(quat({ x: 0, y: yaw, z: 0 }));
      expect(Math.abs(raw.x)).toBeCloseTo(180, 6); // three.js's own choice
      const c = canonicalRotation(raw);
      expect([c.x, c.z]).toEqual([0, 0]);
      expect(rotationAngle(c, { x: 0, y: yaw, z: 0 })).toBeLessThan(1e-6);
    }
  });

  it("gives back every stored triple unchanged when the rotation did not change", () => {
    // Within ~0.03° of y = ±90 (here 89.999) three.js snaps to gimbal lock and
    // its own triple is already off by ~3e-4°; that case is left to it.
    for (const r of stored.filter((s) => Math.abs(Math.abs(s.y) - 90) === 0 || Math.abs(Math.abs(s.y) - 90) > 0.05)) {
      const c = canonicalRotation(decompose(quat(r)), r);
      // Same angles, up to writing ±180 either way.
      for (const k of ["x", "y", "z"] as const) expect(Math.min(Math.abs(c[k] - r[k]), 360 - Math.abs(c[k] - r[k]))).toBeLessThan(1e-4);
    }
  });

  it("always returns the same rotation it was given", () => {
    for (const previous of stored)
      for (const axis of [X, Y, Z])
        for (const angle of [0.001, 5, 45, 95, 179, -30, -91]) {
          const q = turn(previous, axis, angle);
          expect(rotationAngle(canonicalRotation(decompose(q), previous), decompose(q))).toBeLessThan(1e-6);
        }
  });

  it("stays continuous through small repeated turns across ±90° and ±180°", () => {
    for (const [start, axis] of [[{ x: 0, y: 85, z: 0 }, Y], [{ x: 0, y: 175, z: 0 }, Y], [{ x: 0, y: -175, z: 0 }, Y], [{ x: 0, y: -85, z: 0 }, Y], [{ x: 85, y: 0, z: 0 }, X], [{ x: 0, y: 0, z: 175 }, Z]] as const) {
      let r: Rotation = { ...start };
      for (let i = 0; i < 20; i++) {
        const next = canonicalRotation(decompose(turn(r, axis, 1)), r);
        // One degree of turn never shows as a jump of more than a degree on any
        // axis, apart from the sign flip at ±180 (the same angle).
        for (const k of ["x", "y", "z"] as const) {
          const step = Math.abs(next[k] - r[k]);
          expect(Math.min(step, 360 - step)).toBeLessThan(1.0001);
        }
        r = next;
      }
      expect(rotationAngle(r, decompose(turn(start, axis, 20)))).toBeLessThan(1e-6);
    }
  });

  it("keeps a tilted object's x − z steady through gimbal lock, where Euler angles must swing", () => {
    let r: Rotation = { x: 20, y: 85, z: -10 };
    for (let i = 0; i < 12; i++) {
      const next = canonicalRotation(decompose(turn(r, Y, 1)), r);
      expect(rotationAngle(next, decompose(turn(r, Y, 1)))).toBeLessThan(1e-6);
      expect(Math.abs(next.x - next.z - (r.x - r.z))).toBeLessThan(1.5);
      r = next;
    }
  });
});

describe("rotationAngle", () => {
  it("is zero for two ways of writing one rotation and sees the smallest edit", () => {
    expect(rotationAngle({ x: 180, y: 48.66, z: 180 }, { x: 0, y: 131.34, z: 0 })).toBeLessThan(1e-9);
    expect(rotationAngle({ x: 30, y: 90, z: 0 }, { x: 0, y: 90, z: -30 })).toBeLessThan(1e-6);
    // The inspector steps 0.1°; a gizmo drag can be finer. Both count as edits.
    expect(rotationAngle({ x: 0, y: 10, z: 0 }, { x: 0, y: 10.1, z: 0 })).toBeCloseTo(0.1, 9);
    expect(rotationAngle({ x: 0, y: 10, z: 0 }, { x: 0, y: 10.0001, z: 0 })).toBeCloseTo(0.0001, 9);
  });
});
