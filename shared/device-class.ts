/**
 * Whether a device or backend name is a CPU, or a CPU implementation of a GPU
 * API. Work done there is CPU evidence whatever label the run gives itself.
 * Names are compared without case, spaces or punctuation, so "Swift Shader"
 * and "CPU reference" match. A name that passes is still only a report.
 * scripts/intelligence/domain/gpu/classify.mjs keeps the finer classes for
 * visual receipts; a test checks that the two agree.
 */
const SOFTWARE = ["llvmpipe", "lavapipe", "softpipe", "swiftshader", "subzero", "swrast", "osmesa", "mesaoffscreen",
  "microsoftbasicrender", "basicrenderdriver", "warp", "cpureference", "scenographistcpu"];
/** A remoting or paravirtual adapter: the device behind it is not known. */
const VIRTUAL = ["virgl", "virtio", "venus", "vmwaresvga", "svga3d", "paravirtual", "parallelsdisplay", "qxl", "bochs", "cirrus"];

export type DeviceNameKind = "software" | "virtual" | "not-software";
export function deviceNameKind(...names: (string | null | undefined)[]): DeviceNameKind {
  const text = names.map(n => String(n ?? "").normalize("NFKD").toLowerCase());
  const flat = text.map(n => n.replace(/[^a-z0-9]+/g, "")).join("|");
  const words = text.flatMap(n => n.split(/[^a-z0-9]+/));
  if (SOFTWARE.some(k => flat.includes(k)) || words.includes("cpu") || words.includes("software")) return "software";
  return VIRTUAL.some(k => flat.includes(k)) ? "virtual" : "not-software";
}
