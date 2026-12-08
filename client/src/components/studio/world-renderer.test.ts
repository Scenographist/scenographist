import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import type { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { SceneObject } from "@shared/scene";
import { newWorldObject } from "@shared/world";
import { mountWorld } from "./world-renderer";

const spark = vi.hoisted(() => ({
  renderers: [] as Array<{ dispose: ReturnType<typeof vi.fn>; lodSplatCount: number }>,
  splats: [] as Array<{ dispose: ReturnType<typeof vi.fn> }>,
  initialize: () => Promise.resolve(),
}));
const MockGroup = await vi.hoisted(async () => (await import("three")).Group);
vi.mock("@sparkjsdev/spark", () => {
  const Group = MockGroup;
  return {
    SplatEdit: Group,
    SplatEditSdf: Group,
    SplatEditSdfType: { BOX: "box" },
    SplatEditRgbaBlendMode: { MULTIPLY: "multiply" },
    SparkRenderer: class extends Group {
      dispose = vi.fn();
      lodSplatCount: number;
      constructor(options: { lodSplatCount: number }) { super(); this.lodSplatCount = options.lodSplatCount; spark.renderers.push(this); }
    },
    SplatMesh: class extends Group {
      initialized: Promise<this>;
      numSplats = 121;
      dispose = vi.fn();
      constructor() { super(); this.initialized = spark.initialize().then(() => this); spark.splats.push(this); }
    },
  };
});
afterEach(() => { vi.unstubAllGlobals(); spark.renderers = []; spark.splats = []; spark.initialize = () => Promise.resolve(); });
const object = (id: string): SceneObject => ({
  ...newWorldObject(id, { width: 24, height: 12, depth: 18 }, id, { state: "succeeded", splatKey: `users/u/${id}.splat`, pointCount: 121 }),
  provenance: "visual only",
});
function context(world = new THREE.Scene()) {
  const root = new THREE.Group(); world.add(root);
  return {
    root,
    options: { world, renderer: {} as THREE.WebGLRenderer, assetUrl: (key: string) => key, loader: {} as GLTFLoader, layout: "desktop" as const, signal: new AbortController().signal, note: vi.fn() },
  };
}

it("does not load hidden layers, allocate renderer resources or report them as loaded", async () => {
  const c=context(), hidden={...object('hidden'),visible:false};
  const dispose=mountWorld(c.root,hidden,c.options);
  await Promise.resolve();
  expect(spark.renderers).toHaveLength(0);expect(spark.splats).toHaveLength(0);
  expect(c.root.children).toHaveLength(0);expect(c.options.note).not.toHaveBeenCalled();
  dispose();dispose();
});

it("shares Spark within a viewport, isolates other viewports and frees it after the last layer", async () => {
  const a = context(), a2 = context(a.options.world), b = context();
  const disposeA = mountWorld(a.root, object("a"), a.options);
  await vi.waitFor(() => expect(spark.splats).toHaveLength(1));
  const disposeA2 = mountWorld(a2.root, object("a2"), a2.options);
  await vi.waitFor(() => expect(spark.splats).toHaveLength(2));
  const disposeB = mountWorld(b.root, object("b"), b.options);
  await vi.waitFor(() => expect(spark.splats).toHaveLength(3));
  expect(spark.renderers).toHaveLength(2);
  disposeA(); disposeA();
  expect(spark.renderers[0].dispose).not.toHaveBeenCalled();
  disposeA2();
  expect(spark.renderers[0].dispose).toHaveBeenCalledTimes(1);
  expect(spark.renderers[1].dispose).not.toHaveBeenCalled();
  disposeB();
  expect(spark.renderers[1].dispose).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => spark.splats.forEach((splat) => expect(splat.dispose).toHaveBeenCalledTimes(1)));
});

it("reports asynchronous decode failures as notes and still disposes failed assets", async () => {
  spark.initialize = () => Promise.reject(new Error("Invalid SPLAT header"));
  const c = context();
  const dispose = mountWorld(c.root, object("broken"), c.options);
  await vi.waitFor(() => expect(c.options.note).toHaveBeenCalledWith("broken: splat failed to load (Invalid SPLAT header)"));
  dispose();
  await vi.waitFor(() => expect(spark.splats[0].dispose).toHaveBeenCalledTimes(1));
});

it("detaches a cancelled layer immediately and frees data decoded after cleanup", async () => {
  let complete!: () => void;
  spark.initialize = () => new Promise<void>((resolve) => { complete = resolve; });
  const c = context();
  const dispose = mountWorld(c.root, object("late"), c.options);
  await vi.waitFor(() => expect(spark.splats).toHaveLength(1));
  dispose();
  expect(c.root.children).toHaveLength(0);
  expect(spark.splats[0].dispose).not.toHaveBeenCalled();
  complete();
  await vi.waitFor(() => expect(spark.splats[0].dispose).toHaveBeenCalledTimes(1));
  expect(c.options.note).not.toHaveBeenCalled();
});

it("does not attach a collider parsed after cleanup and disposes its geometry and texture", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new ArrayBuffer(12))));
  let complete!: (result: { scene: THREE.Group }) => void;
  const parseAsync = vi.fn(() => new Promise((resolve) => { complete = resolve; }));
  const c = context(); c.options.loader = { parseAsync } as unknown as GLTFLoader;
  const collider = new THREE.Group();
  const geometry = new THREE.BoxGeometry(), texture = new THREE.Texture();
  const material = new THREE.MeshStandardMaterial({ map: texture });
  collider.add(new THREE.Mesh(geometry, material));
  const resources = [geometry, material, texture].map((resource) => vi.spyOn(resource, "dispose"));
  const o = object("collider"); o.params = { ...o.params, showCollider: true, colliderKey: "users/u/collider.glb" };
  const dispose = mountWorld(c.root, o, c.options);
  await vi.waitFor(() => expect(parseAsync).toHaveBeenCalled());
  dispose(); complete({ scene: collider });
  await vi.waitFor(() => resources.forEach((spy) => expect(spy).toHaveBeenCalledTimes(1)));
  expect(collider.parent).toBeNull();
});

it("sets the shared renderer LOD target and restores it after a lower-budget layer leaves", async () => {
  const a = context(), b = context(a.options.world);
  const final = object("final"); final.params = { ...final.params, quality: "final" };
  const disposeA = mountWorld(a.root, final, a.options);
  await vi.waitFor(() => expect(spark.renderers).toHaveLength(1));
  expect(spark.renderers[0].lodSplatCount).toBe(2_000_000);
  const disposeB = mountWorld(b.root, object("draft"), b.options);
  await vi.waitFor(() => expect(spark.splats).toHaveLength(2));
  expect(spark.renderers[0].lodSplatCount).toBe(500_000);
  disposeB(); expect(spark.renderers[0].lodSplatCount).toBe(2_000_000);
  disposeA();
});
it("does not create a renderer for unknown-count phone worlds", async () => {
  const c = context(), unknown = object("unknown"); unknown.params = { ...unknown.params, pointCount: null };
  const dispose = mountWorld(c.root, unknown, { ...c.options, layout: "phone" });
  expect(c.options.note).toHaveBeenCalledWith(expect.stringContaining("unknown points"));
  expect(spark.splats).toHaveLength(0); dispose();
});
