/**
 * What the host refuses before a kernel runs (#446), and how it may split the
 * work. A shader is not asked to defend itself: WGSL leaves the result of bad
 * input to the device, so two correct backends could answer differently.
 */
import { KERNEL, SPEC, type Case, type KernelId } from './conformance';

const within = (x: number, lo: number, hi: number) => x >= lo && x <= hi, whole = Number.isInteger, dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: number[]) => Math.abs(dot(v, v) - 1) <= 1e-5, metres = (v: number[]) => v.every(x => within(x, -1000, 1000));
const screen = (v: number[]) => v.every(x => within(x, -32768, 32768)), size = (x: number) => whole(x) && within(x, 1, 8192);
interface Rule { params?: (p: number[]) => string | null; record?: (v: number[], p: number[]) => string | null }
const no = (ok: boolean, why: string) => ok ? null : why;

const RULES: Record<KernelId, Rule> = {
  'world-to-view': {
    params: p => no(p.length === 12 && metres(p.slice(0, 3)), 'camera is more than 1000 m from the origin') ?? no([3, 6, 9].every(o => unit(p.slice(o, o + 3))) && [[3, 6], [3, 9], [6, 9]].every(([a, b]) => Math.abs(dot(p.slice(a, a + 3), p.slice(b, b + 3))) <= 1e-5), 'camera axes are not unit vectors at right angles'),
    record: v => no(metres(v), 'point is more than 1000 m from the origin') },
  'near-clip': {
    params: p => no(p.length === 1 && within(p[0], 0.001, 100), 'near plane is not between 0.001 and 100 m'),
    // The view position of a point can be farther than the point: camera and point may lie on opposite sides.
    record: v => no([0, 8, 16].every(o => v.slice(o, o + 3).every(x => within(x, -4000, 4000)) && metres(v.slice(o + 3, o + 6))), 'corner is too far away') },
  'perspective-project': {
    params: p => no(p.length === 4 && p[0] > 0 && p[1] > 0, 'field of view or aspect is not positive') ?? no(size(p[2]) && size(p[3]), 'frame is not 1 to 8192 pixels a side'),
    record: v => no(within(v[2], 0.001, 2000), 'depth is not between 0.001 and 2000 m') },
  coverage: { record: v => no(screen(v), 'position is outside the guard band') },
  'depth-test': { record: v => no([0, 2, 4, 6].every(o => within(v[o], 0, 1000)), '1/depth is not between 0 and 1000') },
  'perspective-correct-interpolation': { record: v => no(v.slice(0, 3).every(x => within(x, 0, 1)), 'barycentric is not between 0 and 1') ?? no(v.slice(3, 6).every(x => x > 0 && x <= 1000), '1/depth is not above 0, up to 1000') },
  'texture-nearest': { params: p => no(p.slice(0, 2).every(x => whole(x) && within(x, 1, 4096)), 'texture is not 1 to 4096 texels a side') ?? no(p.length === 2 + p[0] * p[1] * 3, 'texel count does not match the size') },
  'lambert-point-lights': {
    params: p => no(p.length >= 5 && (p.length - 5) % 7 === 0 && p.length <= 5 + 64 * 7, 'not 0 to 64 whole lights') ?? no(p[3] >= 0 && p[4] >= 0, 'ambient or exposure is negative')
      ?? no(p.slice(5).every((x, i) => i % 7 < 3 || x >= 0), 'light colour or intensity is negative'),
    record: (v, p) => no(v.slice(0, 3).every(x => x >= 0), 'albedo is negative') ?? no(unit(v.slice(6, 9)), 'normal is not a unit vector') ?? no(v[9] === 0 || v[9] === 1, 'unlit is not 0 or 1')
      ?? no(Array.from({ length: (p.length - 5) / 7 }, (_, i) => Math.hypot(...[0, 1, 2].map(k => p[5 + i * 7 + k] - v[3 + k]))).every(d => d === 0 || d >= 0.001), 'light is closer than 1 mm but not at the point') },
  // Up to one pixel past the frame: a recorded fixture samples at 8192.5, and both candidates were judged on it.
  'proxy-hatch': { record: v => no(within(v[3], 0, 8193) && within(v[4], 0, 8193), 'sample is outside the frame') ?? no(v[5] === 0 || v[5] === 1, 'proxy is not 0 or 1') },
  'sample-accumulate': { params: p => no(p.length === 1 && whole(Math.sqrt(p[0])) && within(p[0], 1, 64), 'sample count is not a square from 1 to 64'),
    record: (v, p) => no(v.every(x => within(x, 0, 65504)), 'colour is not between 0 and 65,504') ?? no(v.slice(p[0] * 3).every(x => x === 0), 'an unused sample is not 0') },
  'id-pass': { record: v => no([2, 12].every(o => [0, 3, 6].every(k => screen(v.slice(o + k, o + k + 2)) && within(v[o + k + 2], 0, 1000))), 'corner is outside the guard band or its 1/depth is not between 0 and 1000')
    ?? no(screen(v.slice(0, 2)), 'pixel is outside the guard band') ?? no(v[11] >= 0 && v[21] >= 0, 'id is negative') },
  'display-encode': {},
  'beam-shape': {
    params: p => no(p.length === 8 && metres(p.slice(0, 3)), 'light is more than 1000 m from the origin') ?? no(unit(p.slice(3, 6)), 'axis is not a unit vector')
      ?? no(within(p[6], 0.008, 1.05), 'beam is not 1° to 120° wide') ?? no(p[7] === 0 || within(p[7], 0.2, 1300), 'exponent is neither 0 nor between 0.2 and 1300'),
    record: (v, p) => no(metres(v), 'point is more than 1000 m from the origin') ?? no(Math.hypot(...[0, 1, 2].map(k => p[k] - v[k])) >= 0.001, 'light is closer than 1 mm') },
  'texture-wrap': { params: p => no(p.length === 2 && p.every(x => x === 0 || x === 1 || x === 2), 'wrap is not 0, 1 or 2'), record: v => no(v.every(x => within(x, -1e6, 1e6)), 'position is more than a million repeats away') },
};

/** Why the host must refuse this case, or null. The first problem found. Not-a-number and infinity are refused earlier, by checkCase. */
export function refusal({ kernel, params, records }: Case): string | null {
  const rule = RULES[kernel], wrong = rule.params?.(params) ?? (!rule.params && params.length ? 'takes no parameters' : null);
  if (wrong) return `${kernel}: ${wrong}`;
  for (const [i, v] of records.entries()) { const why = rule.record?.(v, params); if (why) return `${kernel}: record ${i}: ${why}`; }
  return null;
}

export interface Dispatch { firstRecord: number; records: number; workgroups: number }
/**
 * Splits records into dispatches that every conforming device accepts. One
 * record belongs to one invocation, so the workgroup size cannot change a result.
 */
export function dispatches(kernel: KernelId, records: number, workgroupSize: number): Dispatch[] {
  const { maxInvocationsPerWorkgroup, maxWorkgroupsPerDispatch, maxStorageBindingBytes } = SPEC.dispatch;
  if (!whole(records) || records < 0) throw new RangeError('records must be a whole number');
  if (!whole(workgroupSize) || !within(workgroupSize, 1, maxInvocationsPerWorkgroup)) throw new RangeError(`workgroup size must be 1 to ${maxInvocationsPerWorkgroup}`);
  const words = Math.max(KERNEL[kernel].in.length, KERNEL[kernel].out.length);
  const most = Math.min(workgroupSize * maxWorkgroupsPerDispatch, Math.floor(maxStorageBindingBytes / (words * 4))), list: Dispatch[] = [];
  for (let at = 0; at < records; at += most) { const n = Math.min(most, records - at); list.push({ firstRecord: at, records: n, workgroups: Math.ceil(n / workgroupSize) }); }
  return list;
}
