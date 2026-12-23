import { expect, it } from "vitest";
import * as THREE from "three";
import { checkLodDocument, lodInput, lodGeometry } from "./lod-optimize";
import { simplifyLod } from "./lod-core";
const document = (extra: object) => {
  const text = new TextEncoder().encode(
    JSON.stringify({ asset: { version: "2.0" }, ...extra }),
  );
  const data = new ArrayBuffer(20 + text.length);
  new DataView(data).setUint32(12, text.length, true);
  new Uint8Array(data, 20).set(text);
  return data;
};
it("refuses lossy export features before decoding/upload and accepts configured static compression", () => {
  for (const name of ["KHR_texture_basisu", "VENDOR_unknown"])
    expect(() =>
      checkLodDocument(document({ extensionsUsed: [name] })),
    ).toThrow(/Source unchanged/);
  for (const extra of [
    { animations: [{}] },
    { skins: [{}] },
    { meshes: [{ primitives: [{ targets: [{}] }] }] },
    { meshes: [{ primitives: [{ mode: 1 }] }] },
  ])
    expect(() => checkLodDocument(document(extra))).toThrow(
      /unsupported|triangle/,
    );
  expect(() =>
    checkLodDocument(
      document({
        extensionsUsed: [
          "KHR_draco_mesh_compression",
          "EXT_meshopt_compression",
          "EXT_mesh_gpu_instancing",
        ],
      }),
    ),
  ).not.toThrow();
});
it("reads normalized/interleaved attributes semantically and preserves their tuples through simplification", async () => {
  const g = new THREE.PlaneGeometry(2, 2, 16, 16);
  const colors = new Uint8Array(g.attributes.position.count * 3).fill(128);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3, true));
  const packed = lodInput(g, 0.5),
    result = lodGeometry(await simplifyLod(packed));
  expect(
    packed.attributes.find((a) => a.name === "color")!.values[0],
  ).toBeCloseTo(128 / 255);
  expect(result.attributes.color.getX(0)).toBeCloseTo(128 / 255);
  expect(result.attributes.normal.count).toBe(result.attributes.uv.count);
  expect(result.index!.count).toBeLessThan(g.index!.count);
  result.dispose();
  g.dispose();
});
