import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";

/** Dispose resources owned by this tree, once each, including GPU textures. */
export function disposeObject(root: THREE.Object3D, skipCachedAssets = false) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((object) => {
    if (skipCachedAssets && object.userData.cachedAsset) return;
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (!material) continue;
      materials.add(material);
      for (const value of Object.values(material))
        if ((value as THREE.Texture | null)?.isTexture) textures.add(value as THREE.Texture);
    }
  });
  geometries.forEach((g) => g.dispose());
  materials.forEach((m) => m.dispose());
  textures.forEach((t) => t.dispose());
}

/**
 * One parsed template per resolved URL for this viewport's lifetime. Mounted
 * clones share GPU resources; selection/tool changes must not refetch models
 * or dispose those resources. Failed loads are evicted so a later edit retries.
 */
export function createModelCache() {
  const loader = new GLTFLoader();
  const controller = new AbortController();
  const models = new Map<string, Promise<GLTF>>();
  let disposed = false;
  return {
    load(url: string) {
      let model = models.get(url);
      if (!model) {
        model = fetch(url, { credentials: "include", signal: controller.signal })
          .then(async (response) => {
            if (!response.ok) throw new Error(`Asset HTTP ${response.status}`);
            const data = await response.arrayBuffer();
            if (data.byteLength < 12 || new DataView(data).getUint32(0, true) !== 0x46546c67)
              throw new Error("Stored asset is not GLB; showing its measured box");
            const gltf = await loader.parseAsync(data, "");
            if (disposed) {
              disposeObject(gltf.scene);
              throw new Error("Viewport closed");
            }
            return gltf;
          })
          .catch((error) => {
            if (models.get(url) === model) models.delete(url);
            throw error;
          });
        models.set(url, model);
      }
      return model;
    },
    retain(urls: Set<string>) {
      for (const [url, promise] of Array.from(models)) {
        if (urls.has(url)) continue;
        models.delete(url);
        void promise.then((gltf) => disposeObject(gltf.scene), () => {});
      }
    },
    dispose() {
      disposed = true;
      controller.abort();
      for (const promise of Array.from(models.values()))
        void promise.then((gltf) => disposeObject(gltf.scene), () => {});
      models.clear();
    },
  };
}
