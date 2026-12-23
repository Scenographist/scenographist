import type { WebGLRenderer } from "three";
import type { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

type Decoders = ReturnType<typeof import("./gltf-decoders").createGLTFDecoders>;

/** Blockout-only views don't need to transfer or initialize model decoders. */
export function createStudioGLTFLoader(renderer: WebGLRenderer) {
  let decoders: Promise<Decoders> | undefined;
  let disposed = false;
  const parseAsync: GLTFLoader["parseAsync"] = async (data, path) => {
    if (disposed) throw new Error("Model decoder closed");
    decoders ??= import("./gltf-decoders").then(({ createGLTFDecoders }) => {
      if (disposed) throw new Error("Model decoder closed");
      return createGLTFDecoders(renderer);
    });
    const { loader } = await decoders;
    if (disposed) throw new Error("Model decoder closed");
    return loader.parseAsync(data, path);
  };
  return {
    loader: { parseAsync },
    dispose() {
      if (disposed) return;
      disposed = true;
      void decoders?.then((instance) => instance.dispose(), () => {});
    },
  };
}
