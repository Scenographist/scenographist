import type { WebGLRenderer } from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { createStudioGLTFLoader } from "./gltf-loader";
import { disposeObject } from "./model-cache";
import { validateGlb } from "./glb-validation";
import { glbResponse } from "./glb-response";

export function abortModel(signal?: AbortSignal) {
  if (signal?.aborted)
    throw new DOMException("Model operation cancelled", "AbortError");
}
/** An independently owned model for editing/export/preview. Uses exactly the
 * Studio decoder factory; never releases resources from the mounted cache. */
export async function parseOwnedModel(
  data: ArrayBuffer,
  renderer: WebGLRenderer,
  signal?: AbortSignal,
) {
  abortModel(signal);
  validateGlb(data);
  const pipeline = createStudioGLTFLoader(renderer);
  let gltf: GLTF | undefined,
    released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (gltf) disposeObject(gltf.scenes ?? [gltf.scene]);
    pipeline.dispose();
  };
  try {
    const started = performance.now();
    gltf = await pipeline.loader.parseAsync(data, "");
    abortModel(signal);
    return {
      gltf,
      bytes: data.byteLength,
      decodeMs: performance.now() - started,
      release,
    };
  } catch (error) {
    release();
    throw error;
  }
}
export async function loadOwnedModel(
  url: string,
  renderer: WebGLRenderer,
  signal?: AbortSignal,
  check?: (data: ArrayBuffer) => void,
) {
  const started = performance.now();
  const data = await glbResponse(
    await fetch(url, { credentials: "include", signal }),
  );
  const fetchMs = performance.now() - started;
  if (check) {
    validateGlb(data);
    check(data);
  }
  return { ...(await parseOwnedModel(data, renderer, signal)), fetchMs };
}
