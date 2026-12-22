/**
 * World layer rendering (#12): a world's splat drawn by Spark beside the
 * three.js mesh objects, its collider as a wireframe, exposure and tint on the
 * splat only, and a clip box that cuts the world away outside it. Spark is
 * loaded on demand, so scenes without a world never fetch it.
 */
import * as THREE from "three";
import type { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { SceneObject } from "@shared/scene";
import { worldFrame, worldLoad, type WorldLayout, type WorldParams } from "@shared/world";
import { disposeObject } from "./model-cache";
import { disposeTextures } from "./owned-textures";

/** Spark's stream bridge expects EOF, not a rejected nextChunk callback. Close
 * on transport failure/cancellation, retain the failure separately, and cancel
 * the source reader so a removed world does not keep downloading in a worker. */
function splatStream(body: ReadableStream<Uint8Array>, signal: AbortSignal, failed: (error: unknown) => void) {
  const reader = body.getReader();
  let ended = false;
  let output: ReadableStreamDefaultController<Uint8Array>;
  const detach = () => signal.removeEventListener("abort", abort);
  const abort = () => {
    if (ended) return;
    ended = true;
    detach();
    output.close();
    void reader.cancel().catch(() => undefined).then(() => reader.releaseLock());
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      output = controller;
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    },
    async pull(controller) {
      try {
        const part = await reader.read();
        if (ended) return;
        if (part.done) {
          ended = true;
          detach();
          reader.releaseLock();
          controller.close();
        } else controller.enqueue(part.value);
      } catch (error) {
        if (!ended) { failed(error); abort(); }
      }
    },
    async cancel(reason) {
      if (ended) return;
      ended = true;
      detach();
      try { await reader.cancel(reason); } finally { reader.releaseLock(); }
    },
  });
}

export interface WorldContext {
  world: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  assetUrl: (key: string) => string;
  loader: Pick<GLTFLoader, "parseAsync">;
  layout: WorldLayout;
  signal: AbortSignal;
  /** A line for the viewport's notes: not loaded, reduced detail, errors. */
  note: (message: string) => void;
}

/** Splat colour for exposure (stops) and tint; mesh objects are not touched. */
export function splatColour(params: Pick<WorldParams, "exposure" | "tint">) {
  return new THREE.Color(params.tint).multiplyScalar(2 ** params.exposure);
}

export function layoutFor(width: number): WorldLayout {
  return width <= 640 ? "phone" : "desktop";
}

/**
 * The group that places a world's splat and collider in scene metres: floor at
 * the scene floor after metric scale and raw ground alignment, then turned
 * upright (180° about X) for y-down files, then turned by the placement yaw
 * about scene +Y (#162). The splat and the
 * collider share it, so the collider wireframe lines up with the splat.
 */
export function worldFrameGroup(object: Pick<SceneObject, "size" | "params">) {
  const frame = worldFrame(object.params as WorldParams);
  const group = new THREE.Group();
  // Subtract the raw-frame ground offset before the optional X flip.
  const groundY = frame.flipX === 0 ? -frame.groundOffset : frame.groundOffset;
  group.position.y = -object.size.height / 2 + groundY;
  // "YXZ": the upright flip (X) applies first, then yaw about scene +Y, so a
  // positive yaw turns the world the same way whether or not it is flipped.
  group.rotation.set(frame.flipX, frame.yaw, 0, "YXZ");
  group.scale.setScalar(frame.scale);
  group.userData.worldFrame = true;
  return group;
}

// Each viewport owns a scene; multiple world layers share its Spark renderer.
// A second viewport must never replace the first one's renderer reference.
const sparkRenderers = new WeakMap<THREE.Scene, {
  object: THREE.Object3D & { dispose(): void; lodSplatCount?: number };
  budgets: Map<string, number>;
  users: number;
}>();

/**
 * Mount a world into its root group (positioned at the object's box centre).
 * Returns a disposer.
 */
export function mountWorld(root: THREE.Group, object: SceneObject, context: WorldContext): () => void {
  const params = object.params as WorldParams;
  const disposers: (() => void)[] = [];
  const transfer = new AbortController();
  let disposed = false;
  const active = () => !disposed && !context.signal.aborted;
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener("abort", cleanup);
    transfer.abort();
    disposers.splice(0).reverse().forEach((dispose) => dispose());
  };
  // Hidden layers release their renderer budget/assets and contribute no load
  // messages. An invisible parent group alone would still download the splat.
  if (!object.visible || context.signal.aborted) return cleanup;
  context.signal.addEventListener("abort", cleanup, { once: true });
  // The clip box, always drawn so a designer can see what is kept.
  if (params.clip) {
    const { centre, size } = params.clip;
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(size.width, size.height, size.depth)),
      new THREE.LineBasicMaterial({ color: 0xf5d90a }),
    );
    outline.position.set(centre.x, centre.y, centre.z);
    outline.userData.worldClip = object.id;
    context.world.add(outline);
    disposers.push(() => { context.world.remove(outline); disposeObject(outline); });
  }
  if (params.state !== "succeeded" || !params.splatKey) return cleanup;
  const frame = worldFrameGroup(object);
  root.add(frame);
  disposers.push(() => root.remove(frame));

  const load = worldLoad(params.pointCount, context.layout, params.quality);
  if (load.mode === "not-loaded") {
    context.note(
      `${object.name}: not loaded on this layout · ${params.pointCount === null ? "unknown" : params.pointCount.toLocaleString()} points (budget ${load.budget.toLocaleString()})`,
    );
    return cleanup;
  }
  if (load.mode === "reduced")
    context.note(`${object.name}: reduced detail · ${params.pointCount?.toLocaleString()} points over the ${load.budget.toLocaleString()} budget`);

  void import("@sparkjsdev/spark")
    .then(async ({ SparkRenderer, SplatMesh, SplatEdit, SplatEditSdf, SplatEditSdfType, SplatEditRgbaBlendMode }) => {
      if (!active()) return;
      const response = await fetch(context.assetUrl(params.splatKey!), { credentials: "include", signal: transfer.signal });
      if (!active()) { await response.body?.cancel(); return; }
      if (!response.ok || !response.body) throw new Error(`Splat HTTP ${response.status}: no readable asset`);
      let transportError: unknown = null;
      const stream = splatStream(response.body, transfer.signal, error => { transportError = error; });
      const length = Number(response.headers.get("Content-Length"));
      let shared = sparkRenderers.get(context.world);
      if (!shared) {
        const spark = new SparkRenderer({ renderer: context.renderer, lodSplatCount: load.budget });
        context.world.add(spark);
        shared = { object: spark, users: 0, budgets: new Map() };
        sparkRenderers.set(context.world, shared);
      }
      const owned = shared;
      owned.users++;
      owned.budgets.set(object.id, load.budget);
      owned.object.lodSplatCount = Math.min(...Array.from(owned.budgets.values()));
      disposers.push(() => {
        owned.budgets.delete(object.id);
        if (owned.budgets.size) owned.object.lodSplatCount = Math.min(...Array.from(owned.budgets.values()));
        if (--owned.users === 0) {
          context.world.remove(owned.object);
          owned.object.dispose();
          sparkRenderers.delete(context.world);
        }
      });
      const splat = new SplatMesh({
        stream,
        streamLength: Number.isSafeInteger(length) && length > 0 ? length : params.byteSize ?? undefined,
        fileName: params.splatKey!,
        // Small files stay unchanged; larger layers share the renderer target.
        // A target controls LOD selection, not download/decoder memory.
        lod: params.pointCount === null || params.pointCount > load.budget, lodAbove: load.budget,
      });
      splat.recolor = splatColour(params);
      splat.userData.worldSplat = object.id;
      frame.add(splat);
      // The constructor starts asynchronous decoding. Observe its promise so
      // failed assets produce a visible note instead of an unhandled rejection.
      // Defer final disposal until it settles: late decoded data is also freed.
      void splat.initialized.then(() => {
        if (active()) {
          if (transportError) {
            context.note(`${object.name}: splat failed to load (${String(transportError)})`);
            cleanup();
          } else {
            // Spark discards the base array for LOD-only output. Zero base
            // splats therefore does not mean an empty decoded environment.
            const lod = splat.packedSplats?.lodSplats ?? splat.extSplats?.lodSplats;
            if (splat.numSplats > 0) context.note(`${object.name}: ${splat.numSplats.toLocaleString()} splats loaded`);
            else if (lod && lod.getNumSplats() > 0)
              context.note(`${object.name}: splats loaded · LOD ready (${params.pointCount?.toLocaleString() ?? "unknown"} source points)`);
            else {
              context.note(`${object.name}: splat failed to load (empty decoded data)`);
              cleanup();
            }
          }
        }
      }, (error: unknown) => {
        if (active()) {
          context.note(`${object.name}: splat failed to load (${error instanceof Error ? error.message : String(error)})`);
          cleanup();
        }
      });
      if (params.clip) {
        const { centre, size } = params.clip;
        const edit = new SplatEdit({ rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY, softEdge: 0.02 });
        // Opacity 0 outside the box: invert applies the edit outside the SDF.
        const box = new SplatEditSdf({ type: SplatEditSdfType.BOX, opacity: 0, invert: true });
        // The box is in scene metres; attach keeps that placement
        // inside the splat's scaled, flipped frame. The edit stays a child of
        // the splat so it clips this world only.
        box.scale.set(size.width / 2, size.height / 2, size.depth / 2);
        box.position.set(centre.x, centre.y, centre.z);
        edit.add(box);
        context.world.add(edit);
        context.world.updateMatrixWorld(true);
        splat.attach(edit);
        edit.userData.worldClipEdit = object.id;
      }
      disposers.push(() => {
        frame.remove(splat);
        void splat.initialized.then(() => splat.dispose(), () => splat.dispose());
      });
    })
    .catch((error: unknown) => {
      if (active()) {
        context.note(`${object.name}: splat failed to load (${error instanceof Error ? error.message : String(error)})`);
        cleanup();
      }
    });

  if (params.showCollider && params.colliderKey)
    fetch(context.assetUrl(params.colliderKey), { credentials: "include", signal: transfer.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (!active()) { await response.body?.cancel(); return; }
        const gltf = await context.loader.parseAsync(await response.arrayBuffer(), "");
        if (!active()) { disposeObject(gltf.scene); return; }
        const materials = new Set<THREE.Material>();
        const textures = new Set<THREE.Texture>();
        gltf.scene.traverse((node) => {
          const mesh = node as THREE.Mesh;
          if (mesh.isMesh) {
            for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
              materials.add(material);
              for (const value of Object.values(material))
                if ((value as THREE.Texture | null)?.isTexture) textures.add(value as THREE.Texture);
            }
            mesh.material = new THREE.MeshBasicMaterial({ color: 0x88e9bd, wireframe: true });
          }
        });
        materials.forEach((material) => material.dispose());
        disposeTextures(textures);
        gltf.scene.userData.worldCollider = object.id;
        frame.add(gltf.scene);
        disposers.push(() => { frame.remove(gltf.scene); disposeObject(gltf.scene); });
      })
      .catch((e: Error) => {
        if (active() && e.name !== "AbortError") context.note(`${object.name}: collider failed to load (${e.message})`);
      });
  return cleanup;
}
