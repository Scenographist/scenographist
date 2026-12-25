// SCENO-INT-14 (#594): classify the device a render ran on, from the names a
// probe or browser reports, independently of any label the run gives itself.
//
// Names are normalised (case, spaces, hyphens, underscores and punctuation
// removed) before matching, so "CPU reference", "cpu-reference",
// "Swift Shader" and "LLVMpipe" all match. A list of exact names, as used
// elsewhere, misses these variants: a farm record with backend
// "CPU reference" was accepted as GPU evidence in a December check of #404.
//
// Classes:
//   cpu-reference – the project's own CPU renderer
//   software      – a CPU implementation of a GPU API (llvmpipe, lavapipe,
//                   softpipe, SwiftShader, WARP, Microsoft Basic Render, …)
//   virtual       – a paravirtual or remoting GPU whose real device is unknown, or a share of a card
//   physical      – a named hardware vendor, a graphics product name and a driver version
//   unknown       – anything else, including empty or placeholder names
// "physical" is the probe's self-report. It is not attestation.

export const DEVICE_CLASSES = ['cpu-reference', 'software', 'virtual', 'physical', 'unknown'];

export const norm = (s) => String(s ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '');

const CPU_REFERENCE = ['cpureference', 'cpuref', 'pinnedreference', 'scenographistcpu'];
const SOFTWARE = ['llvmpipe', 'lavapipe', 'softpipe', 'swiftshader', 'subzero', 'softwarerasterizer', 'softwarerenderer',
  'microsoftbasicrender', 'basicrenderdriver', 'warp', 'mesaoffscreen', 'osmesa', 'swrast', 'cpudevice', 'cpuadapter', 'vulkancpu', 'portablecomputinglanguage', 'pocl', 'pthread', 'emulat'];
const VIRTUAL = ['virgl', 'virtio', 'venus', 'vmwaresvga', 'svga3d', 'paravirtual', 'parallelsdisplay', 'qxl', 'bochs', 'cirrus'];
// A share of an NVIDIA card: a vGPU profile ("NVIDIA A40-8Q") or a MIG partition. Its timing and memory are not the card's.
const GPU_SHARE = /-\d+[qcab]\b|\bmig\b/i;
const VENDORS = ['nvidia', 'geforce', 'quadro', 'tesla', 'amd', 'radeon', 'instinct', 'intel', 'uhdgraphics', 'apple', 'mali', 'adreno', 'powervr', 'qualcomm', 'imagination'];
// Processor product names. AMD, Intel and Apple make both, so the vendor alone does not show a GPU:
// PoCL reports "pthread-AMD EPYC 7763 64-Core Processor", Intel's CPU runtime "Intel(R) Xeon(R) Platinum 8370C".
const PROCESSOR = ['epyc', 'ryzen', 'threadripper', 'opteron', 'athlon', 'xeon', 'pentium', 'celeron', 'intelratom', 'intelatom', 'corei3', 'corei5', 'corei7', 'corei9', 'coretm', 'coreultra', 'coreprocessor', 'neoverse', 'cortex'];
const GRAPHICS = ['graphics', 'radeon', 'geforce', 'quadro', 'tesla', 'instinct', 'mali', 'adreno'];
// A GPU must be named as one. A list of processor names always misses the next one: "Intel(R) N100", "NVIDIA Grace",
// "AMD Eng Sample: 100-000000897-03". NVIDIA's data-centre GPUs carry only a model number, and Apple's share the chip's name.
const GPU_NAMES = [...GRAPHICS, 'firepro', 'iris', 'immortalis', 'powervr', 'datacentergpu', 'applegpu'];
const GPU_WORDS = /\b(arc|gtx|rtx|nvs|titan)\b/;
const NVIDIA_MODEL = /\bnvidia (graphics|(l|t|p|k|v|m|a|h|b)\d{1,4}[a-z]{0,2}|gh200|gb[23]00)\b/;
const namesGpu = (device) => {
  const text = String(device ?? '').replace(/\((r|tm)\)|[®™]/gi, ' ').normalize('NFKD').toLowerCase().replace(/[\s_-]+/g, ' ');
  return GPU_NAMES.some((k) => norm(device).includes(k)) || GPU_WORDS.test(text) || NVIDIA_MODEL.test(text);
};
const PLACEHOLDER = /^(|unknown|unk|na|none|null|undefined|tbd|todo|other|gpu|device|adapter|generic|default|x+)$/;

/** Software names are checked first: "ANGLE (Google, Vulkan (SwiftShader Device))" is software, whatever wraps it. */
export function classifyDevice({ executed, adapter, device, driver } = {}) {
  const reasons = [];
  const names = [adapter, device, driver].map(norm);
  const all = names.join('|');
  if (executed === 'cpu-reference' || CPU_REFERENCE.some((k) => all.includes(k))) {
    reasons.push(executed === 'cpu-reference' ? 'executed-by-cpu-reference' : 'cpu-reference-name');
    return { deviceClass: 'cpu-reference', reasons };
  }
  if (executed !== 'gpu') return { deviceClass: 'unknown', reasons: ['executed-kind-not-recognised'] };
  // A bare "cpu" token anywhere in adapter or device marks a software path.
  const words = [adapter, device].flatMap((s) => String(s ?? '').toLowerCase().split(/[^a-z0-9]+/));
  if (SOFTWARE.some((k) => all.includes(k)) || words.includes('cpu') || words.includes('software')) {
    reasons.push('software-renderer-name');
    return { deviceClass: 'software', reasons };
  }
  if (VIRTUAL.some((k) => all.includes(k))) return { deviceClass: 'virtual', reasons: ['virtual-gpu-name'] };
  if (/nvidia|grid/.test(names[0] + names[1]) && GPU_SHARE.test(String(device ?? ''))) return { deviceClass: 'virtual', reasons: ['shared-gpu-name'] };
  if (PROCESSOR.some((k) => names[0].includes(k) || names[1].includes(k))) {
    // "AMD Ryzen 7 7840U w/ Radeon 780M Graphics" is a processor's name that mentions its GPU: either could have run.
    return GRAPHICS.some((k) => names[0].includes(k) || names[1].includes(k))
      ? { deviceClass: 'unknown', reasons: ['processor-or-its-graphics'] }
      : { deviceClass: 'software', reasons: ['processor-name'] };
  }
  if (PLACEHOLDER.test(names[0]) && PLACEHOLDER.test(names[1])) return { deviceClass: 'unknown', reasons: ['no-device-name'] };
  if (!VENDORS.some((k) => names[0].includes(k) || names[1].includes(k))) return { deviceClass: 'unknown', reasons: ['no-known-hardware-vendor'] };
  const appleMetal = names[1].includes('apple') && (names[1].includes('metal') || names[2].includes('metal'));
  if (!namesGpu(device) && !appleMetal) return { deviceClass: 'unknown', reasons: ['no-gpu-product-name'] };
  if (/\b(w\/|with)\s/i.test(String(device ?? ''))) return { deviceClass: 'unknown', reasons: ['processor-or-its-graphics'] };
  if (PLACEHOLDER.test(names[2]) || !/\d/.test(String(driver ?? ''))) return { deviceClass: 'unknown', reasons: ['no-driver-version'] };
  return { deviceClass: 'physical', reasons: ['hardware-vendor-and-driver-reported'] };
}
