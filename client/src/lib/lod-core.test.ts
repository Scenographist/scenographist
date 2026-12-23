import { expect, it } from "vitest";
import * as THREE from "three";
import { LOD_ERROR_LIMIT, simplifyLod, type LodInput } from "./lod-core";
function input(geometry: THREE.BufferGeometry, ratio = 0.5): LodInput {
  return {
    ratio,
    indices: new Uint32Array(geometry.index!.array),
    groups: geometry.groups.map((g) => ({
      ...g,
      materialIndex: g.materialIndex ?? 0,
    })),
    attributes: Object.entries(geometry.attributes).map(([name, a]) => ({
      name,
      size: a.itemSize,
      values: new Float32Array(
        Array.from({ length: a.count * a.itemSize }, (_, i) =>
          a.getComponent(Math.floor(i / a.itemSize), i % a.itemSize),
        ),
      ),
    })),
  };
}
it("deterministically simplifies curved geometry without changing retained UVs or normals", async () => {
  const original = input(new THREE.SphereGeometry(1, 64, 32));
  const [a, b] = await Promise.all([
    simplifyLod(original),
    simplifyLod(original),
  ]);
  expect(a).toEqual(b);
  expect(a.indices.length).toBeLessThan(original.indices.length);
  expect(a.error).toBeLessThanOrEqual(LOD_ERROR_LIMIT + 1e-7);
  const tuple = (attrs: LodInput["attributes"], i: number) =>
    attrs
      .flatMap((a) =>
        Array.from(a.values.subarray(i * a.size, (i + 1) * a.size)),
      )
      .join(",");
  const source = new Set(
    Array.from({ length: original.attributes[0].values.length / 3 }, (_, i) =>
      tuple(original.attributes, i),
    ),
  );
  for (let i = 0; i < a.attributes[0].values.length / 3; i++)
    expect(source.has(tuple(a.attributes, i))).toBe(true);
  const p = a.attributes.find((a) => a.name === "position")!.values;
  for (let i = 0; i < p.length; i += 3)
    expect(Math.hypot(p[i], p[i + 1], p[i + 2])).toBeCloseTo(1, 5);
  expect(Array.from(original.indices)).toEqual(
    Array.from(input(new THREE.SphereGeometry(1, 64, 32)).indices),
  );
});
it("preserves separate material partitions and locks their borders", async () => {
  const g = new THREE.PlaneGeometry(2, 2, 32, 32),
    half = g.index!.count / 2;
  g.clearGroups();
  g.addGroup(0, half, 0);
  g.addGroup(half, half, 1);
  const before = input(g),
    after = await simplifyLod(before);
  expect(after.groups.map((g) => g.materialIndex)).toEqual([0, 1]);
  expect(after.groups.reduce((n, g) => n + g.count, 0)).toBe(
    after.indices.length,
  );
  const positions = after.attributes.find((a) => a.name === "position")!.values;
  const box = new THREE.Box3().setFromBufferAttribute(
    new THREE.BufferAttribute(positions, 3),
  );
  expect(box.min.toArray()).toEqual([-1, -1, 0]);
  expect(box.max.toArray()).toEqual([1, 1, 0]);
});
it("refuses malformed indices, non-finite attributes and unsupported streams instead of losing them", async () => {
  const base = input(new THREE.BoxGeometry());
  await expect(
    simplifyLod({ ...base, indices: new Uint32Array([99999, 1, 2]) }),
  ).rejects.toThrow(/Index/);
  await expect(
    simplifyLod({
      ...base,
      attributes: [
        ...base.attributes,
        { name: "skinWeight", size: 4, values: new Float32Array(96) },
      ],
    }),
  ).rejects.toThrow(/Unsupported/);
  const bad = structuredClone(base);
  bad.attributes[0].values[0] = NaN;
  await expect(simplifyLod(bad)).rejects.toThrow(/Non-finite/);
  await expect(
    simplifyLod({
      ...base,
      groups: [{ start: 3, count: 3, materialIndex: 0 }],
    }),
  ).rejects.toThrow(/groups/);
});
