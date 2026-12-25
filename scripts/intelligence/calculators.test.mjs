// Expected values are worked out by hand here, not read back from the module.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CALCULATORS, CalculationError, calculate } from './calculators.mjs';
import { DOMAINS } from './specialists.mjs';

const value = (name, args) => calculate(name, args).value;
const frame = (apertureWidth) => ({ width: 3000, height: 2000, depth: 100, apertureWidth, apertureHeight: 1500 });
const close = (actual, expected, within = 1e-12) => assert.ok(Math.abs(actual - expected) <= within, `${actual} is not ${expected}`);

test('geometry: the #543 frame is 0.300 m3, and 0.270 m3 once its aperture is 2.20 m wide', () => {
  assert.deepEqual(value('opening_volume', frame(2000)), { mm3: 300_000_000, m3: 0.3 });
  assert.deepEqual(value('opening_volume', frame(2200)), { mm3: 270_000_000, m3: 0.27 });
  assert.equal(value('box_overlap', { a: { min: [0, 0, 0], max: [2, 2, 2] }, b: { min: [1, 1, 1], max: [3, 3, 3] } }).volume, 1);
  const placed = value('place_point', { rotationDeg: [0, 90, 0], translation: [1, 0, 0], point: [1, 0, 0] });
  assert.ok(Math.hypot(placed.point[0] - 1, placed.point[1], placed.point[2] + 1) <= placed.bound, 'a quarter turn about Y takes +X to -Z');
  assert.deepEqual(value('scene_to_fabrication', { point: [1, 2, 3] }).point, [1000, -3000, 2000]);
});

test('audio: one second is 24 frames and 48,000 samples', () => {
  assert.equal(value('tick_to_sample', { tick: 960, ticksPerSecond: 960, sampleRate: 48_000 }), 48_000);
  assert.equal(value('sample_to_tick', { sample: 48_000, ticksPerSecond: 960, sampleRate: 48_000 }), 960);
  assert.equal(value('tick_to_frame', { tick: 960, ticksPerSecond: 960, rateNumerator: 24, rateDenominator: 1 }), 24);
  assert.equal(value('tick_to_frame', { tick: 960, ticksPerSecond: 960, rateNumerator: 24_000, rateDenominator: 1001 }), 23);
  close(value('db_to_gain', { db: -20 }), 0.1);
  close(value('distance_gain', { distance: 4, reference: 1, maximum: 100, rolloff: 1 }), 0.25);
  close(value('equal_power_pan', { pan: 0 }).left, Math.SQRT1_2);
});

test('rendering and physics', () => {
  const camera = { position: [0, 0, 5], target: [0, 0, 0], verticalFovDeg: 90, near: 0.1, width: 200, height: 100 };
  const seen = value('project_point', { ...camera, point: [0, 5, 0] });
  close(seen.x, 100); close(seen.y, 0); close(seen.depth, 5);
  assert.deepEqual(value('project_point', { ...camera, point: [0, 0, 9] }), { visible: false });
  close(value('floor_radiance', { albedo: 1, ambient: 0, exposure: 1, light: { position: [0, 2, 0], intensityCd: 4 * Math.PI, color: 1 }, point: [0, 0, 0] }), 1);
  assert.equal(value('srgb_to_linear', { value: 0 }), 0);
  close(value('srgb_to_linear', { value: 1 }), 1);
  close(value('srgb_to_xyy', { rgb: [255, 255, 255] }).x, 0.3127, 1e-9);
  const box = { minX: 1, maxX: 2, minZ: -1, maxZ: 1 };
  assert.deepEqual(value('plan_time_of_impact', { from: { x: 0, z: 0 }, step: { x: 4, z: 0 }, box }), { hit: true, at: 0.25 });
  assert.deepEqual(value('plan_time_of_impact', { from: { x: 0, z: 5 }, step: { x: 4, z: 0 }, box }), { hit: false });
});

test('unknown names, wrong arguments and refused cases throw, and nothing is coerced', () => {
  const refused = [
    ['constructor', {}], ['toString', {}], ['nope', {}], [undefined, {}],
    ['opening_volume', { ...frame(2000), extra: 1 }], ['opening_volume', { ...frame(2000), width: '3000' }], ['opening_volume', { ...frame(2000), width: 0.5 }],
    ['opening_volume', frame(3000)], ['opening_volume', null], ['opening_volume', []],
    ['tick_to_sample', { tick: -1, ticksPerSecond: 960, sampleRate: 48_000 }], ['tick_to_sample', { tick: 1e12, ticksPerSecond: 1, sampleRate: 768_000 }],
    ['db_to_gain', { db: Infinity }], ['db_to_gain', { db: null }], ['equal_power_pan', { pan: 2 }],
    ['distance_gain', { distance: 1, reference: 2, maximum: 1, rolloff: 1 }],
    ['floor_radiance', { albedo: 1, ambient: 0, exposure: 1, light: { position: [0, 0, 0], intensityCd: 1, color: 1 }, point: [0, 0, 0] }],
    ['project_point', { position: [0, 0, 0], target: [0, 0, 0], verticalFovDeg: 90, near: 0.1, width: 2, height: 2, point: [0, 0, 1] }],
    ['plan_time_of_impact', { from: { x: 0, z: 0 }, step: { x: 1, z: 0 }, box: { minX: 1, maxX: 1, minZ: 0, maxZ: 1 } }],
  ];
  // The first case above that reaches a safe-integer limit does so with allowed arguments.
  for (const [name, args] of refused) assert.throws(() => calculate(name, args), CalculationError, `${name} ${JSON.stringify(args)}`);
});

test('every calculation names a real domain, a unit and its arguments', () => {
  for (const [name, entry] of Object.entries(CALCULATORS)) {
    assert.ok(DOMAINS.includes(entry.domain), name);
    assert.ok(entry.unit && Object.keys(entry.args).length > 0, name);
  }
});
