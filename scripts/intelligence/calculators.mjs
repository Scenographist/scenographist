// Exact and reference calculations a specialist may ask for (SCENO-INT-31, #611).
//
// A closed table: each entry names its domain, its arguments and the unit of its
// result, and calls the independent references the domain oracles already use.
// Nothing here reads a file, a clock or the network. A result is a calculation
// from the arguments given, not a measurement of the product.
import { aabbIntersection, placePoint, sceneMetresToZUpMillimetres } from './geometry-oracles.mjs';
import { refDbToGain, refDistanceGain, refPan, refSampleToTick, refTickToFrame, refTickToSample } from './domain/audio/reference.mjs';
import { refFloorRadiance, refPlanTimeOfImpact, refProject, refSrgbDecode, refXyY } from './domain/oracles/render-sim/reference.mjs';

export class CalculationError extends Error {}
const must = (ok, message) => { if (!ok) throw new CalculationError(message); };

const number = (low, high) => (value, name) => must(typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high, `${name} must be a number from ${low} to ${high}`);
const integer = (low, high) => (value, name) => must(Number.isSafeInteger(value) && value >= low && value <= high, `${name} must be a whole number from ${low} to ${high}`);
const vector = (length, each) => (value, name) => {
  must(Array.isArray(value) && value.length === length, `${name} must be ${length} numbers`);
  value.forEach((item, i) => each(item, `${name}[${i}]`));
};
const record = (fields) => (value, name) => {
  must(value && typeof value === 'object' && !Array.isArray(value), `${name} must be an object`);
  const keys = Object.keys(value);
  must(keys.length === Object.keys(fields).length && keys.every((key) => Object.hasOwn(fields, key)), `${name} takes exactly ${Object.keys(fields).join(', ')}`);
  for (const [key, check] of Object.entries(fields)) check(value[key], `${name}.${key}`);
};

const metre = number(-1e6, 1e6);
const point3 = vector(3, metre);
const millimetre = integer(1, 100_000); // keeps every volume below in safe integers
const tick = integer(0, 1e12);
const box = record({ min: point3, max: point3 });
const whole = (value) => {
  must(value <= BigInt(Number.MAX_SAFE_INTEGER), 'the result is too large to state exactly');
  return Number(value);
};

/** name -> { domain, unit, args, run }. `run` returns a number, a list of numbers, or a plain object of them. */
export const CALCULATORS = Object.freeze({
  opening_volume: {
    domain: 'geometry', unit: 'mm3 and m3',
    // Whole millimetres, so a 0.300 m3 frame is exactly that and not 0.30000000000000004.
    args: { width: millimetre, height: millimetre, depth: millimetre, apertureWidth: millimetre, apertureHeight: millimetre },
    run: ({ width, height, depth, apertureWidth, apertureHeight }) => {
      must(apertureWidth < width && apertureHeight < height, 'the aperture must be smaller than the frame');
      const mm3 = (BigInt(width) * BigInt(height) - BigInt(apertureWidth) * BigInt(apertureHeight)) * BigInt(depth);
      return { mm3: whole(mm3), m3: Number(mm3) / 1e9 };
    },
  },
  box_overlap: {
    domain: 'geometry', unit: 'm3', args: { a: box, b: box },
    run: ({ a, b }) => { const { kind, volume, volumeBound } = aabbIntersection(a, b); return { kind, volume, bound: volumeBound }; },
  },
  place_point: {
    domain: 'geometry', unit: 'm', args: { rotationDeg: vector(3, number(-36_000, 36_000)), translation: point3, point: point3 },
    run: ({ rotationDeg, translation, point }) => placePoint(rotationDeg, translation, point),
  },
  scene_to_fabrication: {
    domain: 'cad', unit: 'mm, Z up', args: { point: point3 }, run: ({ point }) => sceneMetresToZUpMillimetres(point),
  },
  tick_to_sample: {
    domain: 'audio', unit: 'samples', args: { tick, ticksPerSecond: integer(1, 1e9), sampleRate: integer(1, 768_000) },
    run: (a) => whole(refTickToSample(a.tick, a.ticksPerSecond, a.sampleRate)),
  },
  sample_to_tick: {
    domain: 'audio', unit: 'ticks', args: { sample: tick, ticksPerSecond: integer(1, 1e9), sampleRate: integer(1, 768_000) },
    run: (a) => whole(refSampleToTick(a.sample, a.ticksPerSecond, a.sampleRate)),
  },
  tick_to_frame: {
    domain: 'audio', unit: 'frames', args: { tick, ticksPerSecond: integer(1, 1e9), rateNumerator: integer(1, 1e6), rateDenominator: integer(1, 1e6) },
    run: (a) => whole(refTickToFrame(a.tick, a.ticksPerSecond, a.rateNumerator, a.rateDenominator)),
  },
  db_to_gain: { domain: 'audio', unit: 'linear gain', args: { db: number(-200, 60) }, run: ({ db }) => refDbToGain(db) },
  distance_gain: {
    domain: 'audio', unit: 'linear gain', args: { distance: number(0, 1e6), reference: number(1e-3, 1e6), maximum: number(1e-3, 1e6), rolloff: number(0, 100) },
    run: (a) => { must(a.reference <= a.maximum, 'reference must not exceed maximum'); return refDistanceGain(a.distance, a.reference, a.maximum, a.rolloff); },
  },
  equal_power_pan: { domain: 'audio', unit: 'linear gain', args: { pan: number(-1, 1) }, run: ({ pan }) => refPan(pan) },
  project_point: {
    domain: 'rendering', unit: 'px, px and depth in m',
    args: { position: point3, target: point3, verticalFovDeg: number(1, 179), near: number(1e-6, 1e6), width: integer(1, 65_536), height: integer(1, 65_536), point: point3 },
    run: ({ width, height, point, ...camera }) => {
      const seen = refProject(camera, width, height, point);
      return seen ? { visible: true, x: seen[0], y: seen[1], depth: seen[2] } : { visible: false };
    },
  },
  floor_radiance: {
    domain: 'rendering', unit: 'relative radiance',
    args: { albedo: number(0, 1), ambient: number(0, 1e6), exposure: number(0, 1e6), light: record({ position: point3, intensityCd: number(0, 1e9), color: number(0, 1) }), point: point3 },
    run: (a) => refFloorRadiance(a),
  },
  srgb_to_linear: { domain: 'rendering', unit: 'linear value', args: { value: number(0, 1) }, run: ({ value }) => refSrgbDecode(value) },
  srgb_to_xyy: {
    domain: 'rendering', unit: 'x, y, Y (0-100)', args: { rgb: vector(3, integer(0, 255)) },
    run: ({ rgb }) => { const [x, y, Y] = refXyY(rgb); return { x, y, Y }; },
  },
  plan_time_of_impact: {
    domain: 'physics', unit: 'fraction of the step',
    args: { from: record({ x: metre, z: metre }), step: record({ x: metre, z: metre }), box: record({ minX: metre, maxX: metre, minZ: metre, maxZ: metre }) },
    run: ({ from, step, box: b }) => {
      must(b.minX < b.maxX && b.minZ < b.maxZ, 'the box must have a positive size');
      const at = refPlanTimeOfImpact(from, step, b);
      return at === null ? { hit: false } : { hit: true, at };
    },
  },
});

/** One calculation. Throws CalculationError for an unknown name, wrong arguments, or a case the reference refuses. */
export function calculate(name, args) {
  must(typeof name === 'string' && Object.hasOwn(CALCULATORS, name), 'unknown calculation');
  const { unit, args: fields, run } = CALCULATORS[name];
  record(fields)(args, name);
  let value;
  try {
    value = run(structuredClone(args));
  } catch (error) {
    throw error instanceof CalculationError ? error : new CalculationError(`${name}: ${error.message}`);
  }
  const numbers = typeof value === 'object' ? Object.values(value).flat() : [value];
  must(numbers.every((item) => typeof item !== 'number' || Number.isFinite(item)), `${name} has no finite result`);
  return { name, unit, value };
}
