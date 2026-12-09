import * as THREE from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { SceneObject } from "@shared/scene";
import { newWorldObject } from "@shared/world";
import { mountWorld, worldFrameGroup } from "./world-renderer";

const spark = vi.hoisted(() => ({
  renderers: [] as Array<{ dispose: ReturnType<typeof vi.fn>; lodSplatCount: number }>,
  splats: [] as Array<{ dispose: ReturnType<typeof vi.fn> }>,
  numSplats: 121,
  options: [] as Array<{ lod?: boolean }>,
  initialize: (_options?: { stream: ReadableStream<Uint8Array> }) => Promise.resolve(),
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
      numSplats = spark.numSplats;
      packedSplats = spark.numSplats === 0 ? { lodSplats: { getNumSplats: () => 1_500_000 } } : undefined;
      dispose = vi.fn();
      constructor(options: { stream: ReadableStream<Uint8Array>; lod?: boolean }) { super(); spark.options.push(options); this.initialized = spark.initialize(options).then(() => this); spark.splats.push(this); }
    },
  };
});
beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => new Response(new ArrayBuffer(32)))); });
afterEach(() => { vi.unstubAllGlobals(); spark.renderers = []; spark.splats = []; spark.options = []; spark.numSplats = 121; spark.initialize = () => Promise.resolve(); });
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


it("keeps clip outlines and SDFs in scene metres when the world root rotates", async () => {
  const c = context();
  const o = object("rotated");
  o.rotation.y = 90;
  o.params = { ...o.params, metricScale: 2, groundOffset: .3, clip: { centre: { x: 5, y: 2, z: 3 }, size: { width: 4, height: 2, depth: 6 } } };
  c.root.position.set(o.position.x, o.position.y, o.position.z);
  c.root.rotation.set(0, Math.PI / 2, 0);
  const dispose = mountWorld(c.root, o, c.options);
  try {
    await vi.waitFor(() => expect(spark.splats).toHaveLength(1));
    c.options.world.updateMatrixWorld(true);
    const outline = c.options.world.getObjectByProperty("type", "LineSegments")!;
    const bounds = new THREE.Box3().setFromObject(outline);
    expect(bounds.getCenter(new THREE.Vector3()).toArray()).toEqual([5, 2, 3]);
    expect(bounds.getSize(new THREE.Vector3()).toArray()).toEqual([4, 2, 6]);
    let sdf: THREE.Object3D | undefined;
    c.root.traverse(node => { if (node.userData.worldClipEdit === o.id) sdf = node.children[0]; });
    expect(sdf).toBeDefined();
    expect(sdf!.getWorldPosition(new THREE.Vector3()).distanceTo(new THREE.Vector3(5, 2, 3))).toBeLessThan(1e-8);
    expect(sdf!.getWorldScale(new THREE.Vector3()).distanceTo(new THREE.Vector3(2, 1, 3))).toBeLessThan(1e-8);
    expect(sdf!.getWorldQuaternion(new THREE.Quaternion()).angleTo(new THREE.Quaternion())).toBeLessThan(1e-8);
    const frame = c.root.children.find(node => node.userData.worldFrame)!;
    expect(new THREE.Vector3(0, -1, 0).applyMatrix4(frame.matrixWorld).y).toBeCloseTo(2.3);
  } finally { dispose(); }
});

it("closes native collider image bitmaps when replacing textured materials with wireframe", async () => {
  class Bitmap { close = vi.fn(); }
  vi.stubGlobal("ImageBitmap", Bitmap);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new ArrayBuffer(12))));
  const image = new Bitmap(), texture = new THREE.Texture(image as unknown as TexImageSource);
  const material = new THREE.MeshStandardMaterial({ map: texture });
  const geometry = new THREE.BoxGeometry(), collider = new THREE.Group();
  collider.add(new THREE.Mesh(geometry, material));
  const c = context(); c.options.loader = { parseAsync: vi.fn(async () => ({ scene: collider })) } as unknown as GLTFLoader;
  const o = object("textured"); o.params = { ...o.params, showCollider: true, colliderKey: "users/u/collider.glb" };
  const dispose = mountWorld(c.root, o, c.options);
  try {
    await vi.waitFor(() => expect(collider.parent).not.toBeNull());
    expect(image.close).toHaveBeenCalledOnce();
  } finally { dispose(); }
});


async function consume(options?: { stream: ReadableStream<Uint8Array> }) {
  const reader = options!.stream.getReader();
  try { while (!(await reader.read()).done) { /* emulate the chunk bridge */ } }
  finally { reader.releaseLock(); }
}

it("ends a cancelled stream, cancels the source and releases late decoder data", async () => {
  const cancel = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ cancel }))));
  spark.initialize = consume;
  const c = context(), dispose = mountWorld(c.root, object("stream-cancel"), c.options);
  await vi.waitFor(() => expect(spark.splats).toHaveLength(1));
  dispose();
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(spark.splats[0].dispose).toHaveBeenCalledOnce());
  expect(c.options.signal.aborted).toBe(false);
  expect(c.options.note).not.toHaveBeenCalled();
});

it("reports an interrupted response body without accepting a partial load", async () => {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) { source = controller; } }))));
  spark.initialize = consume;
  const c = context(), dispose = mountWorld(c.root, object("stream-error"), c.options);
  await vi.waitFor(() => expect(spark.splats).toHaveLength(1));
  source.error(new Error("Interrupted body"));
  await vi.waitFor(() => expect(c.options.note).toHaveBeenCalledWith(expect.stringContaining("splat failed to load (Error: Interrupted body)")));
  expect(c.root.children).toHaveLength(0);
  expect(c.options.note).not.toHaveBeenCalledWith(expect.stringContaining("splats loaded"));
  await vi.waitFor(() => expect(spark.splats[0].dispose).toHaveBeenCalledOnce());
  dispose();
});

it("skips LOD builds within budget and reports LOD readiness without a false zero source count", async () => {
  const c = context(), dispose = mountWorld(c.root, object("small"), c.options);
  await vi.waitFor(() => expect(spark.options).toHaveLength(1));
  expect(spark.options[0].lod).toBe(false);
  dispose();
  spark.numSplats = 0; // Spark LOD-only output has no base-array splats.
  const large = object("large"); large.params = { ...large.params, pointCount: 1_000_000 };
  const release = mountWorld(c.root, large, c.options);
  await vi.waitFor(() => expect(spark.options).toHaveLength(2));
  expect(spark.options[1].lod).toBe(true);
  await vi.waitFor(() => expect(c.options.note).toHaveBeenCalledWith("large: splats loaded · LOD ready (1,000,000 source points)"));
  expect(c.options.note).not.toHaveBeenCalledWith(expect.stringContaining("0 splats loaded"));
  release();
});

it("applies the documented metric ground alignment before optional renderer-axis conversion", () => {
  // Official raw→metric: centre*scale, then y-=ground_plane_offset;
  // Three.js axis conversion is applied only afterwards.
  for (const flipY of [false, true]) {
    const o = object("metric-ground");
    o.params = { ...o.params, metricScale: 2, groundOffset: .3, flipY };
    const root = new THREE.Group(); root.position.y = o.size.height / 2;
    const frame = worldFrameGroup(o); root.add(frame); root.updateMatrixWorld(true);
    for (const y of [.15, 1]) {
      const expected = new THREE.Vector3(2, y * 2 - .3, -4);
      if (flipY) expected.applyAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
      const actual = new THREE.Vector3(1, y, -2).applyMatrix4(frame.matrixWorld);
      expect(actual.distanceTo(expected)).toBeLessThan(1e-8);
    }
  }
});

it("keeps the splat and the collider aligned at yaw 90°: a ray to a collider face hits the splat's point (#162)", async () => {
  // Fixture from #162: provider ground offset −0.42 m, rotated 90°.
  const collider = new THREE.Group();
  // A 2 m raw-frame box; its +X face is at raw x = 1.
  collider.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial()));
  const parseAsync = vi.fn(async () => ({ scene: collider }));
  for (const flipY of [true, false]) {
    const c = context(); c.options.loader = { parseAsync } as unknown as GLTFLoader;
    const o = object(`yaw-${flipY}`);
    o.params = { ...o.params, metricScale: 1.5, groundOffset: -0.42, providerGroundOffset: -0.42, yaw: 90, flipY, showCollider: true, colliderKey: "users/u/collider.glb" };
    c.root.position.y = o.size.height / 2;
    const dispose = mountWorld(c.root, o, c.options);
    await vi.waitFor(() => expect(spark.splats.length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(collider.parent).not.toBeNull());
    const splat = spark.splats.at(-1) as unknown as THREE.Group;
    // The splat and the collider share one placement frame.
    expect(splat.parent).toBe(collider.parent);
    // A splat point that lies on the collider's +X face, in raw file coordinates.
    const marker = new THREE.Object3D(); marker.position.set(1, 0.25, -0.5); splat.add(marker);
    c.options.world.updateMatrixWorld(true);
    const target = marker.getWorldPosition(new THREE.Vector3());
    // Independently: raw → flip (180° about X) → yaw 90° about +Y → scale → ground.
    const expected = new THREE.Vector3(1, 0.25, -0.5);
    if (flipY) expected.applyAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
    expected.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2).multiplyScalar(1.5);
    expected.y += flipY ? -0.42 : 0.42;
    expect(target.distanceTo(expected)).toBeLessThan(1e-9);
    // After yaw 90° the raw +X face points to scene −Z: cast toward it from outside.
    const face = new THREE.Vector3(1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    expect(face.z).toBeCloseTo(-1);
    const origin = target.clone().addScaledVector(face, 10);
    const hits = new THREE.Raycaster(origin, face.clone().negate()).intersectObject(collider, true);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].point.distanceTo(target)).toBeLessThan(1e-6);
    dispose();
  }
});

it("places a world with no yaw exactly as before (#162)", () => {
  const o = object("no-yaw");
  o.params = { ...o.params, groundOffset: 0.3 };
  const a = worldFrameGroup(o);
  o.params = { ...o.params, yaw: 0 };
  const b = worldFrameGroup(o);
  a.updateMatrixWorld(true); b.updateMatrixWorld(true);
  const legacy = new THREE.Group(); legacy.position.y = -o.size.height / 2 + 0.3; legacy.rotation.x = Math.PI; legacy.updateMatrixWorld(true);
  expect(a.matrixWorld.equals(legacy.matrixWorld)).toBe(true);
  expect(b.matrixWorld.equals(legacy.matrixWorld)).toBe(true);
});
