import { FileLoader, type WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import dracoWrapper from "three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url";
import dracoWasm from "three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url";
import basisWasm from "three/examples/jsm/libs/basis/basis_transcoder.wasm?url";

/** KTX2Loader with its worker loaded from a file instead of a blob: see basis.worker.ts. */
class FileWorkerKTX2Loader extends KTX2Loader {
  init(): Promise<void> {
    return (this.transcoderPending ??= new FileLoader().setResponseType("arraybuffer").loadAsync(basisWasm).then((binary) => {
      // A host that answers a missing file with the app's page sends 200. The worker would then never answer.
      if (new DataView(binary as ArrayBuffer).getUint32(0) !== 0x0061736d) throw new Error("The KTX2 texture decoder is not a WebAssembly file");
      this.transcoderBinary = binary as ArrayBuffer;
      this.workerPool.setWorkerCreator(() => {
        const worker = new Worker(new URL("./basis.worker.ts", import.meta.url), { type: "module" });
        // The pool listens for answers only, so a worker that never starts (its file is gone after a
        // deploy, or the network failed) would leave the whole model loading for ever.
        let failed = false;
        const post = worker.postMessage.bind(worker) as (message: unknown, transfer: Transferable[]) => void;
        const refuse = () => worker.dispatchEvent(new MessageEvent("message", { data: { type: "error", error: "The KTX2 texture decoder did not start", data: {} } }));
        worker.addEventListener("error", () => { failed = true; refuse(); });
        worker.postMessage = (message: unknown, transfer: unknown) => failed ? queueMicrotask(refuse) : post(message, transfer as Transferable[]);
        const transcoderBinary = this.transcoderBinary!.slice(0);
        worker.postMessage({ type: "init", config: this.workerConfig, transcoderBinary }, [transcoderBinary]);
        return worker;
      });
    }));
  }
}

/** Decoder bytes come from integrity-locked three@0.187.0, emitted by Vite
 * under hashed same-origin URLs. No CDN or user-provided decoder URL. */
export function createGLTFDecoders(renderer: WebGLRenderer) {
  const draco = new DRACOLoader().setDecoderPath({ js: dracoWrapper, wasm: dracoWasm }).setWorkerLimit(2);
  const basis = new FileWorkerKTX2Loader().setWorkerLimit(2).detectSupport(renderer);
  const loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(basis);
  return { loader, dispose: () => { draco.dispose(); basis.dispose(); } };
}
