import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { createModelCache, disposeObject } from "./model-cache";

const loader = { parseAsync: vi.fn() };
const pipeline = () => ({ loader, dispose: vi.fn() });
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
const glb = () => {
  const json = new TextEncoder().encode('{"asset":{"version":"2.0"}}'.padEnd(28, ' '));
  const data = new ArrayBuffer(20 + json.length), view = new DataView(data);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, data.byteLength, true);
  view.setUint32(12, json.length, true); view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(data, 20).set(json);
  return new Response(data);
};

it('releases cloned instance streams without disposing cached geometry or materials',()=>{
  const original=new THREE.InstancedMesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial(),3);
  const mounted=original.clone();mounted.userData.cachedAsset=true;
  const instance=vi.spyOn(mounted,'dispose'), geometry=vi.spyOn(original.geometry,'dispose'), material=vi.spyOn(original.material as THREE.Material,'dispose');
  const root=new THREE.Group();root.add(mounted);
  disposeObject([root,root],true);
  expect(instance).toHaveBeenCalledTimes(1);expect(geometry).not.toHaveBeenCalled();expect(material).not.toHaveBeenCalled();
  expect(mounted.instanceMatrix.array).not.toBe(original.instanceMatrix.array);
  original.dispose();original.geometry.dispose();(original.material as THREE.Material).dispose();
});

it("shares one fetch and parse across consumers and disposes owned GPU resources once", async () => {
  const geometry = new THREE.BoxGeometry(), texture = new THREE.Texture();
  const material = new THREE.MeshStandardMaterial({ map: texture });
  const scene = new THREE.Group();
  scene.add(new THREE.Mesh(geometry, material), new THREE.Mesh(geometry, material));
  const spies = [geometry, texture, material].map((resource) => vi.spyOn(resource, "dispose"));
  loader.parseAsync.mockResolvedValue({ scene });
  const fetcher = vi.fn(async () => glb());
  vi.stubGlobal("fetch", fetcher);
  const cache = createModelCache(pipeline());
  const [a, b] = await Promise.all([cache.load("/asset.glb"), cache.load("/asset.glb")]);
  expect(a).toBe(b);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(loader.parseAsync).toHaveBeenCalledTimes(1);
  const mounted = scene.clone(true);
  mounted.traverse((node) => { node.userData.cachedAsset = true; });
  disposeObject(mounted, true);
  spies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
  cache.dispose();
  await Promise.resolve();
  spies.forEach((spy) => expect(spy).toHaveBeenCalledTimes(1));
});

it("refuses non-GLB or truncated files and retries failed loads", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response("OBJ")).mockResolvedValueOnce(glb());
  vi.stubGlobal("fetch", fetcher);
  loader.parseAsync.mockResolvedValue({ scene: new THREE.Group() });
  const cache = createModelCache(pipeline());
  await expect(cache.load("/asset.glb")).rejects.toThrow("not GLB");
  await expect(cache.load("/asset.glb")).resolves.toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(2);
  cache.dispose();
});

it("releases a swapped-out model without evicting assets still in the scene", async () => {
  const oldScene = new THREE.Group(), liveScene = new THREE.Group();
  const oldGeometry = new THREE.BoxGeometry(), liveGeometry = new THREE.BoxGeometry();
  oldScene.add(new THREE.Mesh(oldGeometry)); liveScene.add(new THREE.Mesh(liveGeometry));
  const oldDisposed = vi.spyOn(oldGeometry, "dispose"), liveDisposed = vi.spyOn(liveGeometry, "dispose");
  loader.parseAsync.mockResolvedValueOnce({ scene: oldScene }).mockResolvedValueOnce({ scene: liveScene });
  vi.stubGlobal("fetch", vi.fn(async () => glb()));
  const cache = createModelCache(pipeline());
  await cache.load("/old.glb"); await cache.load("/live.glb");
  cache.retain(new Set(["/live.glb"]));
  await Promise.resolve();
  expect(oldDisposed).toHaveBeenCalledTimes(1);
  expect(liveDisposed).not.toHaveBeenCalled();
  cache.dispose(); await Promise.resolve();
  expect(oldDisposed).toHaveBeenCalledTimes(1);
  expect(liveDisposed).toHaveBeenCalledTimes(1);
});

it("retires an in-flight decode once and waits before terminating decoder workers", async () => {
  let complete!: (gltf: any) => void;
  loader.parseAsync.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  vi.stubGlobal("fetch", vi.fn(async () => glb()));
  const decoders = pipeline(), cache = createModelCache(decoders);
  const geometry = new THREE.BoxGeometry(), texture = new THREE.Texture();
  const scene = new THREE.Group();
  scene.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map: texture })));
  const released = vi.spyOn(geometry, "dispose");
  const loading = cache.load("/pending.glb");
  const rejection = expect(loading).rejects.toThrow("Viewport closed");
  await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
  cache.retain(new Set());
  cache.dispose(); cache.dispose();
  expect(decoders.dispose).not.toHaveBeenCalled();
  complete({ scene });
  await rejection;
  await vi.waitFor(() => expect(decoders.dispose).toHaveBeenCalledTimes(1));
  expect(released).toHaveBeenCalledTimes(1);
  await expect(cache.load("/later.glb")).rejects.toThrow("Viewport closed");
});

it("releases shared resources across all GLTF scenes and closes shared image bitmaps once", async () => {
  class Bitmap { close = vi.fn(); }
  vi.stubGlobal("ImageBitmap", Bitmap);
  const bitmap = new Bitmap();
  const texture = new THREE.Texture(bitmap as unknown as ImageBitmap);
  const geometry = new THREE.BoxGeometry(), material = new THREE.MeshStandardMaterial({ map: texture });
  const scenes = [new THREE.Group(), new THREE.Group()];
  scenes.forEach((scene) => scene.add(new THREE.Mesh(geometry, material)));
  const released = [geometry, material, texture].map((r) => vi.spyOn(r, "dispose"));
  loader.parseAsync.mockResolvedValueOnce({ scene: scenes[0], scenes });
  vi.stubGlobal("fetch", vi.fn(async () => glb()));
  const cache = createModelCache(pipeline());
  await cache.load("/scenes.glb");
  cache.dispose();
  released.forEach((spy) => expect(spy).toHaveBeenCalledTimes(1));
  expect(bitmap.close).toHaveBeenCalledTimes(1);
});
