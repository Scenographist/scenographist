/**
 * Does a finished picture still show the layout it was made from? (#1167)
 *
 * It takes the outline of each object from the geometry passes and looks for it
 * in the picture: where it should be, and a few pixels around. An outline that
 * fits clearly better somewhere else has moved. It needs no model and gives the
 * same answer every time.
 *
 * It judges outlines only. It does not estimate depth, does not see an object
 * that was added, and says nothing about how good a picture looks. The limits
 * below were set on the fixtures and are provisional until real pictures exist.
 */
import type { GeometryPasses } from './passes';

export interface LayoutLimits {
  /** Pixels that an outline may be off, and how far around to look, as parts of the width. */
  tolerance: number; reach: number;
  /** How much stronger than the picture's average an outline must be to count as seen. */
  seen: number;
  /** How much better another place must fit before the object counts as moved. */
  better: number;
  /** Objects with a shorter outline are left out. */
  minOutline: number;
  /** Part of the checked outline, by length, that must be seen. */
  minSeen: number;
}
export const LAYOUT_LIMITS: LayoutLimits = { tolerance: 0.004, reach: 0.04, seen: 1.5, better: 1.25, minOutline: 24, minSeen: 0.6 };
export interface OutlineResult { object: string; pixels: number; state: 'kept' | 'moved' | 'not-seen'; /** Where it fits best, in pixels: right and down. */ offset: [number, number]; strength: number }
export interface LayoutCheck {
  schema: 'scenographist.layout-check/1';
  status: 'kept' | 'changed' | 'undecided';
  reasons: string[];
  limits: LayoutLimits;
  /** All outlines together. Finds a picture that moved as a whole. */
  whole: OutlineResult;
  objects: OutlineResult[];
  /** Too small to judge. */
  skipped: string[];
  seenShare: number;
}

/** Strength of the change in brightness at each pixel (Sobel). The border is 0. */
function edges(rgb: Uint8Array, W: number, H: number): Float32Array {
  const light = new Float32Array(W * H), out = new Float32Array(W * H);
  for (let p = 0; p < light.length; p++) light[p] = 0.2126 * rgb[p * 3] + 0.7152 * rgb[p * 3 + 1] + 0.0722 * rgb[p * 3 + 2];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const p = y * W + x, at = (dx: number, dy: number) => light[p + dy * W + dx];
    out[p] = Math.hypot(at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1), at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1));
  }
  return out;
}

export function checkLayout(passes: Pick<GeometryPasses, 'width' | 'height' | 'object' | 'objects'>, picture: { width: number; height: number; rgb: Uint8Array }, limits: LayoutLimits = LAYOUT_LIMITS): LayoutCheck {
  const { width: W, height: H, object } = passes;
  if (picture.width !== W || picture.height !== H || picture.rgb.length !== W * H * 3 || object.length !== W * H) throw new RangeError('The picture and the passes need the same size');
  const strength = edges(picture.rgb, W, H), average = strength.reduce((a, b) => a + b, 0) / strength.length;
  const tolerance = Math.max(1, Math.round(limits.tolerance * W)), reach = Math.max(tolerance + 2, Math.round(limits.reach * W));
  const outlines = new Map<number, number[]>(), all: number[] = [];
  // Pixels so near the border that they cannot be looked for all around would favour some directions.
  for (let y = reach + 1; y < H - reach - 1; y++) for (let x = reach + 1; x < W - reach - 1; x++) {
    const p = y * W + x, o = object[p];
    if ([p - 1, p + 1, p - W, p + W].every(q => object[q] === o)) continue;
    all.push(p);
    if (!o) continue;
    const known = outlines.get(o);
    if (known) known.push(p); else outlines.set(o, [p]);
  }
  const judge = (name: string, pixels: number[]): OutlineResult => {
    let here = 0, best = 0, offset: [number, number] = [0, 0];
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      let sum = 0;
      for (const p of pixels) sum += strength[p + dy * W + dx];
      const mean = pixels.length ? sum / pixels.length : 0;
      if (Math.max(Math.abs(dx), Math.abs(dy)) <= tolerance) here = Math.max(here, mean);
      if (mean > best) { best = mean; offset = [dx, dy]; }
    }
    const relative = (v: number) => (average > 0 ? v / average : 0);
    const state = relative(best) < limits.seen ? 'not-seen' : best > limits.better * here ? 'moved' : relative(here) < limits.seen ? 'not-seen' : 'kept';
    return { object: name, pixels: pixels.length, state, offset, strength: relative(here) };
  };
  const objects: OutlineResult[] = [], skipped: string[] = [];
  passes.objects.forEach((id, i) => {
    const pixels = outlines.get(i + 1);
    if (pixels && pixels.length >= limits.minOutline) objects.push(judge(id, pixels));
    else if (object.includes(i + 1)) skipped.push(id);
  });
  const whole = judge('*', all), total = objects.reduce((n, o) => n + o.pixels, 0), seenShare = total ? objects.filter(o => o.state !== 'not-seen').reduce((n, o) => n + o.pixels, 0) / total : 0;
  const reasons = [
    ...(whole.state === 'moved' ? [`the picture moved by ${whole.offset.join(', ')} pixels`] : []),
    ...objects.filter(o => o.state === 'moved').map(o => `${o.object} moved by ${o.offset.join(', ')} pixels`),
    ...(total && seenShare < limits.minSeen ? [`only ${Math.floor(seenShare * 100)}% of the outlines can be seen`] : []),
  ];
  // With nothing to look for there is no answer. That is not a pass.
  return { schema: 'scenographist.layout-check/1', status: !total ? 'undecided' : reasons.length ? 'changed' : 'kept', reasons, limits, whole, objects, skipped, seenShare };
}
