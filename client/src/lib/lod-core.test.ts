import { expect, it } from "vitest";
import * as THREE from "three";
import { LOD_ERROR_LIMIT, simplifyLod, type LodInput } from "./lod-core";
import { MAX_LOD_VERTICES } from "./lod-limits";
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

// Each limit is tried on both sides, so loosening or tightening it by one fails here.
const triangle = (change: Partial<LodInput> = {}): LodInput => ({
  ratio: 0.5,
  indices: new Uint32Array([0, 1, 2]),
  groups: [],
  attributes: [
    { name: "position", size: 3, values: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) },
  ],
  ...change,
});
const stream = (name: string, size: number, vertices = 3) => ({
  name,
  size,
  values: new Float32Array(size * vertices),
});
const withStreams = (...extra: LodInput["attributes"]) =>
  triangle({ attributes: [...triangle().attributes, ...extra] });

it.each<[string, LodInput, RegExp]>([
  ["no positions", triangle({ attributes: [stream("normal", 3)] }), /position stream/],
  ["two-part positions", triangle({ attributes: [stream("position", 2)] }), /position stream/],
  ["half a position", triangle({ attributes: [{ ...stream("position", 3), values: new Float32Array(10) }] }), /position stream/],
  ["no vertices", triangle({ attributes: [stream("position", 3, 0)] }), /at most/],
  ["one vertex too many", triangle({ attributes: [stream("position", 3, MAX_LOD_VERTICES + 1)] }), /at most/],
  ["a ratio of zero", triangle({ ratio: 0 }), /target or triangle/],
  ["a ratio above one", triangle({ ratio: 1.01 }), /target or triangle/],
  ["no triangles", triangle({ indices: new Uint32Array() }), /target or triangle/],
  ["half a triangle", triangle({ indices: new Uint32Array([0, 1, 2, 0]) }), /target or triangle/],
  ["the first index past the end", triangle({ indices: new Uint32Array([0, 1, 3]) }), /Index exceeds/],
  ["a stream for fewer vertices", withStreams(stream("uv", 2, 2)), /Unsupported vertex stream: uv/],
  ["a stream with no parts", withStreams(stream("uv", 0)), /Unsupported vertex stream: uv/],
  ["a stream with five parts", withStreams(stream("color", 5)), /Unsupported vertex stream: color/],
  ["more than 24 values per vertex", withStreams(...["normal", "uv", "uv1", "uv2", "uv3", "color", "tangent"].map((n) => stream(n, 4))), /Too many/],
  ["a group that starts late", triangle({ groups: [{ start: 3, count: 3, materialIndex: 0 }] }), /unordered/],
  ["a group with half a triangle", triangle({ groups: [{ start: 0, count: 2, materialIndex: 0 }] }), /unordered/],
  ["a group of negative size", triangle({ groups: [{ start: 0, count: -3, materialIndex: 0 }] }), /unordered/],
  ["a group past the end", triangle({ groups: [{ start: 0, count: 6, materialIndex: 0 }] }), /unordered/],
])("refuses %s", async (_name, bad, message) => {
  await expect(simplifyLod(bad)).rejects.toThrow(message);
});

it.each<[string, LodInput]>([
  ["the largest vertex count", triangle({ attributes: [stream("position", 3, MAX_LOD_VERTICES)] })],
  ["a ratio of one", triangle({ ratio: 1 })],
  ["positions listed after another stream", triangle({ attributes: [stream("uv", 2), ...triangle().attributes] })],
  ["streams with one and four parts", withStreams(stream("uv", 1), stream("tangent", 4))],
  ["exactly 24 values per vertex", withStreams(...["normal", "uv", "uv1", "uv2", "uv3", "color"].map((n) => stream(n, 4)))],
  ["an empty material group", triangle({ groups: [{ start: 0, count: 0, materialIndex: 0 }, { start: 0, count: 3, materialIndex: 1 }] })],
])("accepts %s", async (_name, good) => {
  expect((await simplifyLod(good)).indices).toHaveLength(3);
});

it("keeps a mesh of four triangles as it is, and simplifies the same shape cut finer", async () => {
  // A flat square whose middle vertex adds nothing, so only the size limit keeps it.
  const square = (around: number[]) =>
    triangle({
      ratio: 0.25,
      attributes: [{ name: "position", size: 3, values: new Float32Array([0, 0, 0, ...around]) }],
      indices: Uint32Array.from({ length: around.length }, (_, i) => {
        const n = Math.floor(i / 3), corners = around.length / 3;
        return [0, 1 + n, 1 + ((n + 1) % corners)][i % 3];
      }),
    });
  const four = square([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
  const five = square([-1, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1.5, 0, -1, 1, 0]);
  expect((await simplifyLod(four)).indices).toHaveLength(12);
  expect((await simplifyLod(five)).indices.length).toBeLessThan(15);
});

it("keeps triangles that carry colour detail, whichever stream the colour is", async () => {
  const flat = input(new THREE.PlaneGeometry(1, 1, 16, 16), 0.1);
  const position = flat.attributes.find((a) => a.name === "position")!;
  const vertices = position.values.length / 3;
  // A diagonal band on a 17 by 17 grid of vertices.
  const band = { ...stream("color", 1, vertices), values: Float32Array.from({ length: vertices }, (_, i) => (Math.abs((i % 17) - Math.floor(i / 17)) < 2 ? 1 : 0)) };
  const triangles = async (...extra: LodInput["attributes"]) =>
    (await simplifyLod({ ...flat, attributes: [position, ...extra] })).indices.length / 3;
  const plain = await triangles(stream("uv", 2, vertices));
  expect(plain).toBeLessThan(256);
  expect(await triangles(band, stream("uv", 2, vertices))).toBeGreaterThan(2 * plain);
  expect(await triangles(stream("uv", 2, vertices), band)).toBeGreaterThan(2 * plain);
});
