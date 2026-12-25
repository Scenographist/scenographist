/** Stand areas and relationships for shapes whose answer is known by construction. */
import { describe, expect, it } from "vitest";
import { analyzeExhibition } from "../../shared/lens/experience/exhibition";
import { intersectionArea, unionInside } from "../../shared/lens/experience/planar";

type Point = { x: number; z: number };
const at = (pairs: number[][]): Point[] => pairs.map(([x, z]) => ({ x, z }));
const analyse = (outlines: Point[][]) =>
  analyzeExhibition(
    {
      version: 1, units: "m", profile: "exhibition-event", grid: { origin: { x: 0, z: 0 }, spacing: 1 },
      zones: outlines.map((outline, i) => ({ id: `z${i}`, name: `Stand ${i}`, kind: "booth", outline, objectIds: [], notes: "" })),
      routes: [], pointsOfInterest: [], equipment: [], sequence: [],
    },
    { objects: [], bounds: { width: 100, depth: 100, height: 5 } },
  );
let seed = 591;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const cm = (n: number) => Math.round(n * 100) / 100;

/** Two boxes in one turned frame, often flush. The overlap is that of the same boxes unturned. */
function pair() {
  const yaw = ([0, 90, 180, 270, 45, 60, 33][Math.floor(random() * 7)] * Math.PI) / 180, ox = cm(random() * 40 - 20), oz = cm(random() * 40 - 20);
  const [w1, d1, w2, d2] = [0, 0, 0, 0].map(() => cm(1 + random() * 3));
  const du = random() < 0.4 ? (w1 + w2) / 2 : random() < 0.5 ? (w1 - w2) / 2 : cm(random() * 6 - 3);
  const dv = random() < 0.4 ? (d1 - d2) / 2 : cm(random() * 6 - 3);
  const box = (u: number, v: number, w: number, d: number) =>
    at([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
      const p = u + (a * w) / 2, q = v + (b * d) / 2;
      return [ox + p * Math.cos(yaw) + q * Math.sin(yaw), oz - p * Math.sin(yaw) + q * Math.cos(yaw)];
    }));
  const across = Math.min(w1 / 2, du + w2 / 2) - Math.max(-w1 / 2, du - w2 / 2), along = Math.min(d1 / 2, dv + d2 / 2) - Math.max(-d1 / 2, dv - d2 / 2);
  const zero = (n: number) => Math.abs(n) < 1e-7;
  const relationship = across < -1e-7 || along < -1e-7 ? "separate" : zero(across) && zero(along) ? "point-touch" : zero(across) || zero(along) ? "edge-touch" : "overlap";
  return { stands: [box(0, 0, w1, d1), box(du, dv, w2, d2)], overlap: Math.max(0, across) * Math.max(0, along), total: w1 * d1 + w2 * d2, relationship };
}

describe("stand areas", () => {
  it("answers 2,000 pairs of stands turned together, with the right areas and relationship", () => {
    const seen: Record<string, number> = {};
    for (let i = 0; i < 2000; i++) {
      const { stands, overlap, total, relationship } = pair(), result = analyse(stands), said = JSON.stringify(stands);
      expect(result.relationships[0].relationship, said).toBe(relationship);
      expect(Math.abs(result.relationships[0].overlapAreaM2 - overlap), said).toBeLessThan(1e-9);
      expect(Math.abs(result.utilization.allocatedAreaM2 - (total - overlap)), said).toBeLessThan(1e-9);
      seen[relationship] = (seen[relationship] ?? 0) + 1;
    }
    for (const kind of ["overlap", "edge-touch", "separate"]) expect(seen[kind], kind).toBeGreaterThan(100);
  });
  it("counts holes, notches and repeated stands once", () => {
    const venue = at([[0, 0], [10, 0], [10, 10], [0, 10]]);
    // Four walls round a 2 x 2 m courtyard; their corners overlap.
    const ring = [[[2, 2], [6, 2], [6, 3], [2, 3]], [[2, 5], [6, 5], [6, 6], [2, 6]], [[2, 2], [3, 2], [3, 6], [2, 6]], [[5, 2], [6, 2], [6, 6], [5, 6]]].map(at);
    expect(unionInside(venue, ring)).toBeCloseTo(12, 12);
    expect(unionInside(venue, [...ring, ...ring])).toBeCloseTo(12, 12);
    const notched = at([[0, 0], [6, 0], [6, 6], [4, 6], [4, 2], [2, 2], [2, 6], [0, 6]]);
    expect(intersectionArea(notched, at([[1, 3], [5, 3], [5, 5], [1, 5]]))).toBeCloseTo(4, 12);
    expect(intersectionArea(at([[0, 0], [4, 0], [0, 4]]), at([[4, 4], [0, 4], [4, 0]]))).toBeCloseTo(0, 12);
    expect(unionInside(venue, [at([[8, 8], [12, 8], [12, 12], [8, 12]])])).toBeCloseTo(4, 12);
    expect(unionInside(venue, [])).toBe(0);
  });
  it("still reports a real corner overlap of a tenth of a millimetre", () => {
    const [row] = analyse([at([[0, 0], [2, 0], [2, 2], [0, 2]]), at([[1.9999, 1.9999], [4, 1.9999], [4, 4], [1.9999, 4]])]).relationships;
    expect(row.relationship).toBe("overlap");
    expect(row.overlapAreaM2).toBeCloseTo(1e-8, 12);
  });
  it("refuses outlines that cross too many times instead of stalling", () => {
    const comb = (offset: number, turned: boolean) => {
      const p = Array.from({ length: 31 }, (_, i) => [i, (i % 2 ? 50 : 0) + offset]);
      p.push([31, -1], [0, -1]);
      return at(turned ? p.map(([x, z]) => [z, x]) : p);
    };
    expect(() => unionInside(at([[-90, -90], [90, -90], [90, 90], [-90, 90]]), Array.from({ length: 22 }, (_, i) => comb(i * 0.13, i % 2 === 1)))).toThrow("work budget");
  });
});
