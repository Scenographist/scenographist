import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { canonicalRotation } from "./rotation";

const quat = (r: { x: number; y: number; z: number }) =>
  new THREE.Quaternion().setFromEuler(
    new THREE.Euler(...([r.x, r.y, r.z].map(THREE.MathUtils.degToRad) as [number, number, number]), "ZYX"),
  );
const sameRotation = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
  Math.abs(quat(a).dot(quat(b)));

describe("canonicalRotation", () => {
  it("reads a turn past 90° about the vertical as that yaw, not a flip", () => {
    for (const yaw of [91, 131.34, 179, -100, -179.5, 180]) {
      const decomposed = new THREE.Euler().setFromQuaternion(quat({ x: 0, y: yaw, z: 0 }), "ZYX");
      const deg = { x: THREE.MathUtils.radToDeg(decomposed.x), y: THREE.MathUtils.radToDeg(decomposed.y), z: THREE.MathUtils.radToDeg(decomposed.z) };
      expect(Math.abs(deg.x)).toBeCloseTo(180, 6); // three.js's choice
      const c = canonicalRotation(deg);
      expect(c.x).toBe(0);
      expect(c.z).toBe(0);
      expect(c.y).toBeCloseTo(yaw, 6);
    }
  });

  it("keeps every result the same rotation and leaves small tilts alone", () => {
    const cases = [
      { x: 0, y: 0, z: 0 }, { x: 10, y: 40, z: -5 }, { x: 180, y: 48.66, z: 180 },
      { x: -179.99999999999997, y: -82.69, z: 179.99999999999997 }, { x: 170, y: 20, z: -160 }, { x: 30, y: 89, z: 120 },
    ];
    for (const r of cases) expect(sameRotation(canonicalRotation(r), r)).toBeCloseTo(1, 9);
    expect(canonicalRotation({ x: 10, y: 40, z: -5 })).toEqual({ x: 10, y: 40, z: -5 });
    expect(canonicalRotation({ x: 180, y: 48.66, z: 180 }).y).toBeCloseTo(131.34, 6);
  });
});
