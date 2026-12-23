// SCENO-INT-39 (#619): the tolerance of every oracle, fixed before anything is
// compared. A receipt that carries any other tolerance for a quantity is refused.
export const TOLERANCE_TABLE_VERSION = 'render-sim-tolerances/3';

/** integer: exact match; text: exact string. Others compare |actual - expected| <= tolerance. */
export const UNITS = {
  px: {}, count: { integer: true }, ratio: {}, percent: {}, m: {}, label: { text: true },
};

export const TOLERANCES = {
  // Projection: both sides are double precision on the same pinhole model.
  'projection.px': { unit: 'px', tolerance: 1e-9 },
  'projection.depth': { unit: 'm', tolerance: 1e-9 },
  'projection.side': { unit: 'label', tolerance: 0 },
  // Coverage at pixel centres: exact, edges never placed on a pixel centre except in fill-rule cases.
  'coverage.pixels': { unit: 'count', tolerance: 0 },
  // Fill rule: a shared edge through pixel centres leaves no crack and no gap.
  'fill.crack-pixels': { unit: 'count', tolerance: 0 },
  'depth.winner': { unit: 'label', tolerance: 0 },
  // An edge on a stratum boundary is covered by an exact share of stratified samples, whatever the seed.
  'coverage.stratified-exact': { unit: 'ratio', tolerance: 1e-6 },
  // An edge inside a stratum: the share is within 1/n of the area (n samples per axis).
  'coverage.stratified-bound': { unit: 'ratio', tolerance: 0.25 },
  // The same edge averaged over 256 seeds. Four of the 16 samples fall in the edge's stratum, each covered with
  // probability 0.4, so one render has a standard deviation of 0.061 and the mean 0.0038: 0.015 is about 4 of those.
  'coverage.stratified-mean': { unit: 'ratio', tolerance: 0.015 },
  // Furnace: unlit white is exactly 1; ambient-only grey is albedo x ambient in float32.
  'furnace.unlit-max-error': { unit: 'ratio', tolerance: 0 },
  'furnace.ambient-ratio': { unit: 'ratio', tolerance: 1e-6 },
  // Lambert under a point light, float32 output: product / reference.
  'radiance.ratio': { unit: 'ratio', tolerance: 1e-5 },
  'energy.inverse-square': { unit: 'ratio', tolerance: 1e-5 },
  'energy.lambert-albedo': { unit: 'ratio', tolerance: 1e-5 },
  // sRGB decoding: double precision on both sides.
  'colour.decode-max-error': { unit: 'ratio', tolerance: 1e-12 },
  // 8-bit display codes just below and just above every rounding threshold: exact.
  'colour.wrong-codes': { unit: 'count', tolerance: 0 },
  'colour.display-code': { unit: 'count', tolerance: 0 },
  // The product's sRGB matrix has four decimals. Each entry is off by at most 5e-5, so for any colour
  // chromaticity is off by at most (5e-5 + 1.5e-4) / 0.644 = 3.1e-4 and Y (0 to 100) by at most 0.015.
  'colour.chromaticity': { unit: 'ratio', tolerance: 3.1e-4 },
  'colour.luminance': { unit: 'percent', tolerance: 0.015 },
  // Simulation library self-checks (no product integrator exists).
  'sim.order': { unit: 'ratio', tolerance: 0.1 },
  'sim.energy-ratio': { unit: 'ratio', tolerance: 1e-9 },
  // Product walk-mode collision.
  'collision.outcome': { unit: 'label', tolerance: 0 },
  'collision.ground-height': { unit: 'm', tolerance: 1e-12 },
};

export const REQUIRED_NOT_RUN = ['gpu-renderer', 'shader-validation', 'physics-integrator', 'physical-device', 'envelope-binding'];
