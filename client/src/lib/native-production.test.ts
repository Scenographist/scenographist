import { describe, expect, it } from "vitest";
import { validateBytes } from "gltf-validator";
import { Box3, Mesh, Raycaster, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MOST_TRIANGLES, productionShapes, productionTriangles, type ProductionRecipe } from "@shared/native/production";
import { nativeCompositionSchema, nativeRegenerationDiff } from "@shared/native/composition";
import { compileNativeRecipe, nativeFeatureIds, nativeRecipeSchema } from "@shared/native/recipe";
import { writeNativeGlb } from "@shared/native/glb";

const base = { version: 1, units: "m", id: "shape", revision: 0, name: "Shape" };
const prism = (n: number, r: number) => (n / 2) * Math.sin((2 * Math.PI) / n) * r * r;
type Case = { kind: string; width: number; height: number; depth: number } & Record<string, unknown>;
// `volume` is worked out here from the measurements, never from the code under test.
const cases: [string, Case, { size?: number[]; volume?: number; near?: number }][] = [
  ["pipe", { kind: "pipe", width: 3, height: 0.048, depth: 0.048 }, { size: [3, 0.048, 0.048], volume: 3 * prism(24, 0.024) }],
  ["deck", { kind: "deck", width: 2, height: 0.4, depth: 1, topThickness: 0.1, legSize: 0.05 }, { size: [2, 0.4, 1], volume: 0.2 + 4 * 0.05 * 0.05 * 0.3 }],
  ["LED panels", { kind: "led_panels", width: 4, height: 2, depth: 0.1, columns: 8, rows: 4 }, { size: [4, 2, 0.1], volume: 0.8 }],
  // Tiers of 0.2, 0.4 and 0.6 m, and 40 seats of 0.44 × 0.45 × 0.45 m with a back 0.4 m high and 0.05 m thick.
  ["seating", { kind: "seating", width: 5.5, height: 1.45, depth: 3.6, rows: 4, seatsPerRow: 10, rise: 0.2 }, { volume: 5.5 * 0.9 * 1.2 + 40 * 0.44 * (0.45 * 0.45 + 0.4 * 0.05) }],
  ["flat floor seating", { kind: "seating", width: 2, height: 0.85, depth: 1.8, rows: 2, seatsPerRow: 4, rise: 0 }, { volume: 8 * 0.4 * (0.45 * 0.45 + 0.4 * 0.05) }],
  // A quarter of a ring from 4.2426 m to 4.3426 m.
  ["curved screen", { kind: "curved_screen", width: 6, height: 3, depth: 0.1, arc: 90 }, { volume: (Math.PI / 4) * ((Math.sqrt(18) + 0.1) ** 2 - 18) * 3, near: 0.001 }],
  ["half ring", { kind: "curved_screen", width: 12, height: 4, depth: 0.1, arc: 180 }, { size: [12.2, 4, 6.1], volume: (Math.PI / 2) * (6.1 ** 2 - 36) * 4, near: 0.001 }],
  ["whole ring", { kind: "curved_screen", width: 8, height: 2, depth: 0.1, arc: 360 }, { size: [8.2, 2, 8.2], volume: Math.PI * (4.1 ** 2 - 16) * 2, near: 0.001 }],
  // The cloth's middle line: 10 − 2 × 2 m straight, and two quarter circles of 1.99 m.
  ["cyclorama", { kind: "cyclorama", width: 10, height: 5, depth: 2, thickness: 0.02 }, { size: [10, 5, 2], volume: (6 + Math.PI * 1.99) * 0.02 * 5, near: 0.001 }],
  ["drape", { kind: "drape", width: 3, height: 4, depth: 0.15, folds: 15, thickness: 0.002 }, { size: [3, 4, 0.15] }],
  ["square truss", { kind: "truss", width: 3, height: 0.3, depth: 0.3, form: "straight", section: "square" }, { size: [3, 0.3, 0.3] }],
  ["triangle tower", { kind: "truss", width: 0.3, height: 4, depth: 0.3, form: "tower", section: "triangle" }, { size: [0.3, 4, 0.3] }],
  ["truss corner", { kind: "truss", width: 0.3, height: 0.3, depth: 0.3, form: "corner", section: "square" }, { size: [0.3, 0.3, 0.3], volume: 12 * 0.25 * prism(12, 0.025) }],
];

describe("exact production shapes (#1157)", () => {
  it.each(cases)("%s: closed, facing out, at its measured size, and valid glTF", async (_name, shape, want) => {
    const recipe = { ...base, ...shape }, out = writeNativeGlb(recipe);
    const report = await validateBytes(out.bytes, {});
    expect(report.issues.numErrors, JSON.stringify(report.issues.messages)).toBe(0);
    expect(report.issues.numWarnings, JSON.stringify(report.issues.messages)).toBe(0);
    const gltf = await new GLTFLoader().parseAsync(out.bytes.slice().buffer, "");
    let volume = 0, triangles = 0;
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      const p = node.geometry.attributes.position, n = node.geometry.attributes.normal, index = node.geometry.index!, edges = new Map<string, number>();
      const at = (i: number) => new Vector3().fromBufferAttribute(p, i), key = (v: Vector3) => v.toArray().map((q) => Math.round(q * 1e5)).join();
      let turned = 0;
      for (let i = 0; i < index.count; i += 3) {
        const ids = [0, 1, 2].map((k) => index.getX(i + k)), [a, b, c] = ids.map(at), normal = b.clone().sub(a).cross(c.clone().sub(a));
        for (const id of ids) if (normal.dot(new Vector3().fromBufferAttribute(n, id)) <= 0) turned++;
        [[a, b], [b, c], [c, a]].forEach(([u, v]) => { const f = `${key(u)}|${key(v)}`, r = `${key(v)}|${key(u)}`; edges.set(f, (edges.get(f) ?? 0) + 1); edges.set(r, (edges.get(r) ?? 0) - 1); });
        volume += a.dot(b.clone().cross(c)) / 6; triangles++;
      }
      expect(turned).toBe(0);
      expect(Array.from(edges.values()).filter(Boolean)).toHaveLength(0);
    });
    const size = new Box3().setFromObject(gltf.scene, true).getSize(new Vector3()).toArray();
    want.size?.forEach((v, i) => expect(size[i]).toBeCloseTo(v, 4));
    if (want.volume) expect(Math.abs(volume / want.volume - 1)).toBeLessThan(want.near ?? 1e-5);
    expect(out.volumeM3).toBeCloseTo(volume, 4);
    expect(triangles).toBe(productionTriangles(recipe as unknown as ProductionRecipe));
    expect(out.features.map((f) => f.id)).toEqual(nativeFeatureIds(nativeRecipeSchema.parse(recipe)));
    expect(out.bounds.min[1]).toBeCloseTo(0, 6);
  });
  it("covers every kind", () => expect(new Set(cases.map(([, c]) => c.kind))).toEqual(new Set(Object.keys(productionShapes))));
  it("shows a curved screen's picture face to its centre and a cyclorama's to the audience", async () => {
    for (const [shape, x, z] of [[cases[6][1], 0, -3], [cases[8][1], 0, -0.98]] as const) {
      const gltf = await new GLTFLoader().parseAsync(writeNativeGlb({ ...base, ...shape }).bytes.slice().buffer, "");
      gltf.scene.updateMatrixWorld(true);
      expect(new Raycaster(new Vector3(x, 1, 3), new Vector3(0, 0, -1)).intersectObject(gltf.scene)[0].point.z).toBeCloseTo(z, 2);
    }
  });
  it.each([
    [{ ...cases[0][1], depth: 0.05 }, /diameter/], [{ ...cases[9][1], folds: 200, thickness: 0.05 }, /too tight/], [{ ...cases[9][1], thickness: 0.15 }, /cloth thickness/],
    [{ ...cases[8][1], width: 3 }, /twice as wide/], [{ ...cases[1][1], topThickness: 0.4 }, /higher than its top/], [{ ...cases[3][1], height: 1 }, /back row/], [{ ...cases[2][1], columns: 1.5 }, /./], [{ ...cases[0][1], folds: 3 }, /./],
  ])("refuses what cannot be built (%#)", (shape, why) => {
    const checked = nativeRecipeSchema.safeParse({ ...base, ...shape });
    expect(checked.success).toBe(false);
    expect(JSON.stringify(checked.error!.issues)).toMatch(why);
    expect(() => compileNativeRecipe({ ...base, ...shape })).toThrow();
  });
  it("compares two versions of a composition by the parts they name", () => {
    const world = (revision: number, columns: number) => ({ version: 1, units: "m", id: "w", revision, definitions: [{ ...base, ...cases[2][1], id: "led", columns }, { ...base, ...cases[0][1], id: "pipe" }],
      instances: [] });
    const diff = nativeRegenerationDiff(world(0, 8), world(1, 9), 0);
    expect(diff).toMatchObject({ changedDefinitionIds: ["led"], applicable: true });
  });
  it("limits how much detail one composition holds", () => {
    const big = (id: string) => ({ ...base, ...cases[3][1], id, rows: 60, seatsPerRow: 120, rise: 0, height: 0.85 });
    const world = (n: number) => ({ version: 1, units: "m", id: "w", revision: 0, definitions: Array.from({ length: n }, (_, i) => big(`d${i}`)), instances: [] });
    expect(productionTriangles(big("a") as unknown as ProductionRecipe)).toBeLessThan(MOST_TRIANGLES);
    expect(nativeCompositionSchema.safeParse(world(1)).success).toBe(true);
    expect(nativeCompositionSchema.safeParse(world(2)).success).toBe(false);
    expect(writeNativeGlb(big("a")).bytes.length).toBeLessThan(20_000_000);
  });
});
