import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { parseOwnedModel } from "./owned-model";
const mocks = vi.hoisted(() => ({ parse: vi.fn(), dispose: vi.fn() }));
vi.mock("./gltf-loader", () => ({
  createStudioGLTFLoader: () => ({
    loader: { parseAsync: mocks.parse },
    dispose: mocks.dispose,
  }),
}));
afterEach(() => vi.resetAllMocks());
function envelope() {
  const json = new TextEncoder().encode(
    '{"asset":{"version":"2.0"}}'.padEnd(28, " "),
  );
  const data = new ArrayBuffer(20 + json.length),
    view = new DataView(data);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, data.byteLength, true);
  view.setUint32(12, json.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(data, 20).set(json);
  return data;
}
it("waits for a late aborted decode then releases its resources and decoders once", async () => {
  let finish!: (value: unknown) => void;
  mocks.parse.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const g = new THREE.BoxGeometry(),
    material = new THREE.MeshStandardMaterial(),
    root = new THREE.Group();
  root.add(new THREE.Mesh(g, material));
  const disposed = [vi.spyOn(g, "dispose"), vi.spyOn(material, "dispose")],
    signal = new AbortController();
  const parsing = parseOwnedModel(
    envelope(),
    {} as THREE.WebGLRenderer,
    signal.signal,
  );
  const rejected = expect(parsing).rejects.toThrow("cancelled");
  signal.abort();
  expect(mocks.dispose).not.toHaveBeenCalled();
  finish({ scene: root, scenes: [root] });
  await rejected;
  disposed.forEach((spy) => expect(spy).toHaveBeenCalledTimes(1));
  expect(mocks.dispose).toHaveBeenCalledTimes(1);
});
it("keeps independently owned models alive until explicitly released, without double disposal", async () => {
  const a = new THREE.Group(),
    b = new THREE.Group(),
    ga = new THREE.BoxGeometry(),
    gb = new THREE.BoxGeometry();
  a.add(new THREE.Mesh(ga));
  b.add(new THREE.Mesh(gb));
  mocks.parse
    .mockResolvedValueOnce({ scene: a })
    .mockResolvedValueOnce({ scene: b });
  const da = vi.spyOn(ga, "dispose"),
    db = vi.spyOn(gb, "dispose");
  const first = await parseOwnedModel(envelope(), {} as THREE.WebGLRenderer),
    second = await parseOwnedModel(envelope(), {} as THREE.WebGLRenderer);
  first.release();
  first.release();
  expect(da).toHaveBeenCalledTimes(1);
  expect(db).not.toHaveBeenCalled();
  second.release();
  expect(db).toHaveBeenCalledTimes(1);
  expect(mocks.dispose).toHaveBeenCalledTimes(2);
});
