import * as THREE from "three";
import type { GLTFLoader, GLTF } from "three/addons/loaders/GLTFLoader.js";
import { tagPartReferences } from "./part-mesh";
import { validateGlb } from "./glb-validation";
import { glbResponse } from "./glb-response";
export type MeasuredGLTF = GLTF & {
  loadMeasurement: { bytes: number; fetchMs: number; decodeMs: number };
};

/** Dispose resources owned by this tree, once each, including GPU textures. */
export function disposeObject(
  root: THREE.Object3D | THREE.Object3D[],
  skipCachedAssets = false,
) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const bitmaps = new Set<ImageBitmap>();
  const instances = new Set<THREE.InstancedMesh>();
  for (const tree of Array.isArray(root) ? root : [root])
    tree.traverse((object) => {
      // InstancedMesh.clone copies instance streams even when geometry/materials
      // remain cached. These per-mount GPU buffers must always be released.
      if ((object as THREE.InstancedMesh).isInstancedMesh)
        instances.add(object as THREE.InstancedMesh);
      if (skipCachedAssets && object.userData.cachedAsset) return;
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) geometries.add(mesh.geometry);
      for (const material of Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material]) {
        if (!material) continue;
        materials.add(material);
        for (const value of Object.values(material))
          if ((value as THREE.Texture | null)?.isTexture)
            textures.add(value as THREE.Texture);
      }
    });
  instances.forEach((mesh) => mesh.dispose());
  geometries.forEach((g) => g.dispose());
  materials.forEach((m) => m.dispose());
  textures.forEach((t) => {
    t.dispose();
    const images = Array.isArray(t.source.data)
      ? t.source.data
      : [t.source.data];
    for (const image of images)
      if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap)
        bitmaps.add(image);
  });
  bitmaps.forEach((bitmap) => bitmap.close());
}

/**
 * One parsed template per resolved URL for this viewport's lifetime. Mounted
 * clones share GPU resources; selection/tool changes must not refetch models
 * or dispose those resources. Failed loads are evicted so a later edit retries.
 */
export function createModelCache(pipeline: {
  loader: Pick<GLTFLoader, "parseAsync">;
  dispose: () => void;
}) {
  const { loader } = pipeline;
  const controller = new AbortController();
  type Entry = {
    promise: Promise<MeasuredGLTF>;
    retired: boolean;
    gltf?: GLTF;
  };
  const models = new Map<string, Entry>();
  const pending = new Set<Promise<MeasuredGLTF>>();
  let disposed = false;
  function release(entry: Entry) {
    entry.retired = true;
    if (entry.gltf) {
      disposeObject(entry.gltf.scenes ?? [entry.gltf.scene]);
      entry.gltf = undefined;
    }
  }
  return {
    load(url: string) {
      if (disposed) return Promise.reject(new Error("Viewport closed"));
      let model = models.get(url);
      if (!model) {
        const started = performance.now();
        const entry: Entry = { retired: false, promise: undefined! };
        entry.promise = fetch(url, {
          credentials: "include",
          signal: controller.signal,
        })
          .then(async (response) => {
            const data = await glbResponse(response),
              fetched = performance.now();
            validateGlb(data);
            if (entry.retired) throw new Error("Viewport closed");
            const gltf = await loader.parseAsync(data, "");
            tagPartReferences(gltf);
            entry.gltf = gltf;
            if (entry.retired) {
              release(entry);
              throw new Error("Viewport closed");
            }
            return Object.assign(gltf, {
              loadMeasurement: {
                bytes: data.byteLength,
                fetchMs: fetched - started,
                decodeMs: performance.now() - fetched,
              },
            });
          })
          .catch((error) => {
            if (models.get(url) === entry) models.delete(url);
            throw error;
          });
        model = entry;
        models.set(url, entry);
        pending.add(entry.promise);
        void entry.promise.then(
          () => pending.delete(entry.promise),
          () => pending.delete(entry.promise),
        );
      }
      return model.promise;
    },
    retain(urls: Set<string>) {
      for (const [url, entry] of Array.from(models)) {
        if (urls.has(url)) continue;
        models.delete(url);
        release(entry);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      controller.abort();
      for (const entry of Array.from(models.values())) release(entry);
      models.clear();
      // Let in-flight decodes finish before terminating workers, so their
      // promises settle and their returned geometry/textures can be released.
      void Promise.allSettled(Array.from(pending)).then(() =>
        pipeline.dispose(),
      );
    },
  };
}
