import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { createModelCache, disposeObject } from "./model-cache";

const loader = vi.hoisted(() => ({ parseAsync: vi.fn() }));
vi.mock("three/addons/loaders/GLTFLoader.js", () => ({ GLTFLoader: class { parseAsync = loader.parseAsync; } }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
const glb = () => { const data = new ArrayBuffer(12); new DataView(data).setUint32(0, 0x46546c67, true); return new Response(data); };

it("shares one fetch and parse across consumers and disposes owned GPU resources once", async () => {
  const geometry = new THREE.BoxGeometry(), texture = new THREE.Texture();
  const material = new THREE.MeshStandardMaterial({ map: texture });
  const scene = new THREE.Group();
  scene.add(new THREE.Mesh(geometry, material), new THREE.Mesh(geometry, material));
  const spies = [geometry, texture, material].map((resource) => vi.spyOn(resource, "dispose"));
  loader.parseAsync.mockResolvedValue({ scene });
  const fetcher = vi.fn(async () => glb());
  vi.stubGlobal("fetch", fetcher);
  const cache = createModelCache();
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
  const cache = createModelCache();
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
  const cache = createModelCache();
  await cache.load("/old.glb"); await cache.load("/live.glb");
  cache.retain(new Set(["/live.glb"]));
  await Promise.resolve();
  expect(oldDisposed).toHaveBeenCalledTimes(1);
  expect(liveDisposed).not.toHaveBeenCalled();
  cache.dispose(); await Promise.resolve();
  expect(oldDisposed).toHaveBeenCalledTimes(1);
  expect(liveDisposed).toHaveBeenCalledTimes(1);
});
