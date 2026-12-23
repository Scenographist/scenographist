// SCENO-INT-12 (#592): tolerances, fixed before any comparison runs. A receipt
// whose tolerance for a quantity differs from this table is refused, so a
// tolerance cannot be loosened after seeing a result.
//
// Integer quantities (samples, ticks, frames) compare exactly. Closed-form
// gains computed in float64 allow 1e-12 absolute. Rendered samples are
// Float32Array values (the product renders in float32): 1e-6 absolute, well
// above float32 rounding for amplitudes at or below 1 (about 6e-8) and far
// below the smallest gain step the fixtures use (0.02).

export const TOLERANCE_TABLE_VERSION = 'audio-tolerances/2';

export const UNITS = Object.freeze({
  sample: { integer: true },
  tick: { integer: true },
  frame: { integer: true },
  count: { integer: true },
  ratio: { integer: false },
  s: { integer: false },
  rad: { integer: false },
  label: { integer: false, text: true },
});

export const TOLERANCES = Object.freeze({
  'time.tick-to-sample': { unit: 'sample', tolerance: 0 },
  'time.sample-to-tick': { unit: 'tick', tolerance: 0 },
  'time.tick-to-frame': { unit: 'frame', tolerance: 0 },
  'time.ticks-per-second': { unit: 'tick', tolerance: 0 },
  'time.buffer-offset': { unit: 'sample', tolerance: 0 },
  'time.late-decode': { unit: 'label', tolerance: 0 },
  'guard.refusal': { unit: 'label', tolerance: 0 },
  'gain.ramp': { unit: 'ratio', tolerance: 1e-12 },
  'gain.ramp-length': { unit: 's', tolerance: 1e-12 },
  'gain.envelope': { unit: 'ratio', tolerance: 1e-12 },
  'gain.db': { unit: 'ratio', tolerance: 1e-12 },
  'spatial.distance-gain': { unit: 'ratio', tolerance: 1e-12 },
  'spatial.pan-left': { unit: 'ratio', tolerance: 1e-12 },
  'spatial.pan-right': { unit: 'ratio', tolerance: 1e-12 },
  'spatial.pan-power': { unit: 'ratio', tolerance: 1e-12 },
  'spatial.pan-position': { unit: 'ratio', tolerance: 1e-12 },
  'render.onset': { unit: 'sample', tolerance: 0 },
  'render.amplitude': { unit: 'ratio', tolerance: 1e-6 },
  // Single-bin correlation of a float32 render over whole cycles.
  'signal.phase': { unit: 'rad', tolerance: 1e-6 },
  'signal.amplitude': { unit: 'ratio', tolerance: 1e-6 },
  'render.nonzero-count': { unit: 'count', tolerance: 0 },
});

/** Areas the receipt must always list as not run on this kind of evidence. */
export const REQUIRED_NOT_RUN = Object.freeze(['browser-audio', 'headphone-or-speaker', 'room-acoustics', 'filter', 'envelope-binding']);
