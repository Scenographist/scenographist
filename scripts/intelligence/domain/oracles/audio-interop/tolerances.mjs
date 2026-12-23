// SCENO-INT-40 (#620): tolerances fixed before any comparison.
export const TOLERANCE_TABLE_VERSION = 'audio-interop-tolerances/2';

export const UNITS = { sample: { integer: true }, count: { integer: true }, Hz: { integer: true }, ratio: {}, m: {}, label: { text: true } };

export const TOLERANCES = {
  'sync.time-base': { unit: 'Hz', tolerance: 0 },
  'sync.sample': { unit: 'sample', tolerance: 0 },
  'sync.bracket': { unit: 'label', tolerance: 0 },
  'sync.exact-landing': { unit: 'label', tolerance: 0 },
  'sync.common-grid': { unit: 'Hz', tolerance: 0 },
  'sync.round-trip': { unit: 'label', tolerance: 0 },
  // Output samples are float32: a gain of 1/sqrt(2) is compared after rounding to float32.
  'dsp.ir-amplitude': { unit: 'ratio', tolerance: 0 },
  'dsp.ir-stray-energy': { unit: 'ratio', tolerance: 0 },
  'dsp.linearity': { unit: 'ratio', tolerance: 1e-7 },
  'dsp.shift-invariance': { unit: 'ratio', tolerance: 0 },
  // Reference filter library: closed-form magnitudes, and time-domain energy against the spectrum.
  // Near DC, 1 + a1 + a2 cancels, so double-precision evaluation errs by about eps / w^2:
  // 1e-9 covers fc / fs >= 1e-3 (w >= 6.3e-3) with margin. Lower ratios are out of scope.
  'filter.magnitude': { unit: 'ratio', tolerance: 1e-9 },
  'filter.ir-sum': { unit: 'ratio', tolerance: 1e-9 },
  'filter.parseval': { unit: 'ratio', tolerance: 1e-9 },
  'filter.stable': { unit: 'label', tolerance: 0 },
  // Coordinates: millimetre text carries 6 decimals, so 1e-9 m is the floor.
  'coord.position': { unit: 'm', tolerance: 1e-9 },
  'coord.handedness': { unit: 'ratio', tolerance: 1e-12 },
  'coord.channel-gain': { unit: 'ratio', tolerance: 1e-9 },
  'coord.pan-invariance': { unit: 'ratio', tolerance: 1e-9 },
  'coord.gain-invariance': { unit: 'ratio', tolerance: 1e-9 },
  'coord.side': { unit: 'label', tolerance: 0 },
};

export const REQUIRED_NOT_RUN = ['product-filter', 'browser-audio', 'physical-output', 'gltf-usd-ifc-conformance', 'mvr-receiver-audio', 'envelope-binding'];
