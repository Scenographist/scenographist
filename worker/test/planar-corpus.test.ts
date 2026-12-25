// Generated planar parts (#378): every valid one builds to its drawn volume, every other one is refused, the same way each time.
import { describe, expect, it } from "vitest";
import { evaluateCase, planarCorpus } from "../../scripts/native-cad/planar-corpus";

type P = [number, number];
/** Twice the area of a closed loop, measured from its first corner so a far sketch loses no digits. */
const twice = (loop: P[]) => Math.abs(loop.slice(1).reduce((sum, b, i) => sum + (loop[i][0] - loop[0][0]) * (b[1] - loop[0][1]) - (b[0] - loop[0][0]) * (loop[i][1] - loop[0][1]), 0));

describe("generated planar parts", () => {
  const cases = planarCorpus(40);
  for (const family of new Set(cases.map((c) => c.family))) it(family, () => {
    for (const { valid, spec } of cases.filter((c) => c.family === family)) {
      const result = evaluateCase(spec);
      expect(evaluateCase(spec)).toEqual(result);
      if (!valid) { expect(result).toEqual({ error: expect.any(String) }); continue; }
      if ("error" in result) throw new Error(`${result.error}\n${JSON.stringify(spec)}`);
      const { vertices, triangles } = result.part, o = vertices[0];
      const drawn = ((twice(spec.profile.outer) - spec.profile.holes.reduce((n, h) => n + twice(h.loop), 0)) * spec.extrusion.distance - spec.pockets.reduce((n, p) => n + twice(p.loop) * p.depth, 0)) / 2;
      const mesh = triangles.reduce((sum, t) => {
        const [a, b, c] = t.map((i) => vertices[i].map((v, k) => v - o[k]));
        return sum + (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
      }, 0);
      expect(Math.abs(mesh - drawn) / drawn).toBeLessThan(1e-9);
      expect(Math.abs(result.part.volumeM3 - drawn) / drawn).toBeLessThan(1e-9);
    }
  });
  it("still builds a part just wider than its tolerance", () => {
    const [{ spec }] = cases.filter((c) => c.family === "combs");
    const sliver = (height: number) => evaluateCase({ ...spec, profile: { id: "outline", outer: [[0, 0], [40, 0], [20, height], [0, 0]], holes: [] } });
    expect(sliver(2e-7)).toHaveProperty("part");
    expect(sliver(0.9e-7)).toEqual({ error: "outline: empty profile" });
  });
});
