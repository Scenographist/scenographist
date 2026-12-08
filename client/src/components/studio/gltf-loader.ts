import { LoadingManager, type WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import dracoWrapper from "three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url";
import dracoWasm from "three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url";
import basisWrapper from "three/examples/jsm/libs/basis/basis_transcoder.js?url";
import basisWasm from "three/examples/jsm/libs/basis/basis_transcoder.wasm?url";

/** Decoder bytes come from integrity-locked three@0.187.0, emitted by Vite
 * under hashed same-origin URLs. No CDN or user-provided decoder URL. */
export function createStudioGLTFLoader(renderer: WebGLRenderer) {
  const draco = new DRACOLoader().setDecoderPath({ js: dracoWrapper, wasm: dracoWasm }).setWorkerLimit(2);
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    if (url === "/studio-basis/basis_transcoder.js") return basisWrapper;
    if (url === "/studio-basis/basis_transcoder.wasm") return basisWasm;
    if (url.startsWith("blob:") || url.startsWith("data:")) return url;
    throw new Error("Unexpected transcoder resource");
  });
  const basis = new KTX2Loader(manager).setTranscoderPath("/studio-basis/").setWorkerLimit(2).detectSupport(renderer);
  const loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(basis);
  return { loader, dispose: () => { draco.dispose(); basis.dispose(); } };
}
