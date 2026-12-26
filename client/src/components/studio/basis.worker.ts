/**
 * three's KTX2 worker, as a file of its own (#1266).
 *
 * KTX2Loader normally assembles this worker as a blob, and a blob takes over the page's
 * content policy. The Basis transcoder builds functions from text, which that policy
 * forbids. A worker loaded from a file has the policy its own response carries, so only
 * this one, with no page to reach, may do it: see /assets/basis.worker-* in client/public/_headers.
 */
// @ts-expect-error three ships no types for this file.
import BASIS from "three/examples/jsm/libs/basis/basis_transcoder.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

// The constants KTX2Loader writes into its blob, which three's types leave out.
const three = KTX2Loader as unknown as Record<"EngineFormat" | "EngineType" | "TranscoderFormat" | "BasisFormat", object> & { BasisWorker: () => void };
Object.assign(globalThis, {
  BASIS,
  _EngineFormat: three.EngineFormat,
  _EngineType: three.EngineType,
  _TranscoderFormat: three.TranscoderFormat,
  _BasisFormat: three.BasisFormat,
});
three.BasisWorker();
