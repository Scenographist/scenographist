/**
 * World layer rendering (#12): a world's splat drawn by Spark beside the
 * three.js mesh objects, its collider as a wireframe, exposure and tint on the
 * splat only, and a clip box that cuts the world away outside it. Spark is
 * loaded on demand, so scenes without a world never fetch it.
 */
import * as THREE from "three";
import type { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { SceneObject } from "@shared/scene";
import { worldLoad, type WorldLayout, type WorldParams } from "@shared/world";

export interface WorldContext {
  world: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  assetUrl: (key: string) => string;
  loader: GLTFLoader;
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

let sparkRenderer: { owner: THREE.Scene; object: THREE.Object3D } | null = null;

/**
 * Mount a world into its root group (positioned at the object's box centre).
 * Returns a disposer.
 */
export function mountWorld(root: THREE.Group, object: SceneObject, context: WorldContext): () => void {
  const params = object.params as WorldParams;
  const disposers: (() => void)[] = [];
  // The clip box, always drawn so a designer can see what is kept.
  if (params.clip) {
    const { centre, size } = params.clip;
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(size.width, size.height, size.depth)),
      new THREE.LineBasicMaterial({ color: 0xf5d90a }),
    );
    outline.position.set(centre.x - object.position.x, centre.y - object.position.y, centre.z - object.position.z);
    outline.userData.worldClip = object.id;
    root.add(outline);
  }
  if (params.state !== "succeeded" || !params.splatKey) return () => disposers.forEach((d) => d());

  const load = worldLoad(params.pointCount, context.layout, params.quality);
  if (load.mode === "not-loaded") {
    context.note(
      `${object.name}: not loaded on this layout · ${params.pointCount?.toLocaleString()} points (budget ${load.budget.toLocaleString()})`,
    );
    return () => disposers.forEach((d) => d());
  }
  if (load.mode === "reduced")
    context.note(`${object.name}: reduced detail · ${params.pointCount?.toLocaleString()} points over the ${load.budget.toLocaleString()} budget`);

  void import("@sparkjsdev/spark")
    .then(({ SparkRenderer, SplatMesh, SplatEdit, SplatEditSdf, SplatEditSdfType, SplatEditRgbaBlendMode }) => {
      if (context.signal.aborted) return;
      if (sparkRenderer?.owner !== context.world) {
        const spark = new SparkRenderer({ renderer: context.renderer });
        context.world.add(spark);
        sparkRenderer = { owner: context.world, object: spark };
      }
      const splat = new SplatMesh({
        url: context.assetUrl(params.splatKey!),
        ...(load.mode === "reduced" ? { lod: true, lodScale: load.lodScale } : {}),
      });
      // World origin at the scene floor.
      splat.position.y = -object.size.height / 2;
      splat.recolor = splatColour(params);
      splat.userData.worldSplat = object.id;
      if (params.clip) {
        const { centre, size } = params.clip;
        const edit = new SplatEdit({ rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY, softEdge: 0.02 });
        // Opacity 0 outside the box: invert applies the edit outside the SDF.
        const box = new SplatEditSdf({ type: SplatEditSdfType.BOX, opacity: 0, invert: true });
        box.scale.set(size.width / 2, size.height / 2, size.depth / 2);
        box.position.set(centre.x - object.position.x, centre.y - object.position.y + object.size.height / 2, centre.z - object.position.z);
        edit.addSdf(box);
        splat.add(edit);
      }
      root.add(splat);
      disposers.push(() => {
        root.remove(splat);
        splat.dispose();
      });
    })
    .catch((e: Error) => context.note(`${object.name}: splat failed to load (${e.message})`));

  if (params.showCollider && params.colliderKey)
    fetch(context.assetUrl(params.colliderKey), { credentials: "include", signal: context.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const gltf = await context.loader.parseAsync(await response.arrayBuffer(), "");
        gltf.scene.traverse((node) => {
          const mesh = node as THREE.Mesh;
          if (mesh.isMesh) mesh.material = new THREE.MeshBasicMaterial({ color: 0x88e9bd, wireframe: true });
        });
        gltf.scene.position.y = -object.size.height / 2;
        gltf.scene.userData.worldCollider = object.id;
        root.add(gltf.scene);
      })
      .catch((e: Error) => {
        if (e.name !== "AbortError") context.note(`${object.name}: collider failed to load (${e.message})`);
      });
  return () => disposers.forEach((d) => d());
}
