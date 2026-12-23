/** Scenographist-owned starter geometry. Metres, right-handed, +Y up.
 * This producer contract is independent of the pending full-fidelity take
 * manifest (#374). A successful compile is not fabrication certification.
 */
import { z } from 'zod';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const dimension = z.number().finite().min(.001).max(100);
const common = {
  version: z.literal(1), units: z.literal('m'), id,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  name: z.string().trim().min(1).max(120),
  width: dimension, height: dimension, depth: dimension,
};
export const nativeRecipeSchema = z.discriminatedUnion('kind', [
  z.object({ ...common, kind: z.literal('panel') }).strict(),
  z.object({ ...common, kind: z.literal('platform') }).strict(),
  z.object({ ...common, kind: z.literal('frame'), openingWidth: dimension, openingHeight: dimension }).strict(),
]).superRefine((r, ctx) => {
  if (r.kind === 'frame' && (r.width - r.openingWidth < .002 || r.height - r.openingHeight < .002)) {
    ctx.addIssue({ code: 'custom', message: 'Opening must leave at least 1 mm on every side', path: ['openingWidth'] });
  }
});
export type NativeRecipe = z.infer<typeof nativeRecipeSchema>;
export type Vec3 = [number, number, number];
export interface NativeFeature {
  id: string; parentFeatureId: string; materialSlotId: string;
  name: string; center: Vec3; size: Vec3;
}
export const NATIVE_EVALUATOR = 'scenographist.starter-mesh/v1';

/** Feature IDs never depend on display labels, dimensions, or GLB node order. */
export function compileNativeRecipe(raw: unknown) {
  const recipe = nativeRecipeSchema.parse(raw);
  const features: NativeFeature[] = [];
  const add = (key: string, center: Vec3, size: Vec3) => features.push({
    id: `native:${recipe.id}:${key}`, parentFeatureId: `native:${recipe.id}`,
    materialSlotId: `native:${recipe.id}:${key}:surface`, name: key, center, size,
  });
  const { width: w, height: h, depth: d } = recipe;
  if (recipe.kind === 'frame') {
    const x = (w - recipe.openingWidth) / 2, y = (h - recipe.openingHeight) / 2;
    add('left', [-(w - x) / 2, h / 2, 0], [x, h, d]);
    add('right', [(w - x) / 2, h / 2, 0], [x, h, d]);
    add('bottom', [0, y / 2, 0], [recipe.openingWidth, y, d]);
    add('top', [0, h - y / 2, 0], [recipe.openingWidth, y, d]);
  } else add('body', [0, h / 2, 0], [w, h, d]);
  return {
    evaluator: NATIVE_EVALUATOR, recipe, features,
    bounds: { min: [-w / 2, 0, -d / 2] as Vec3, max: [w / 2, h, d / 2] as Vec3 },
    volumeM3: features.reduce((v, f) => v + f.size[0] * f.size[1] * f.size[2], 0),
    provenance: 'authored' as const, fidelity: 'unreviewed' as const,
    notice: 'Authored parametric geometry; dimensions and fabrication remain subject to review.',
  };
}

/** Unordered object keys are canonical; arrays retain their declared order. */
export function canonicalNativeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite canonical value');
    const out = JSON.stringify(value);
    if (out === undefined) throw new Error('Unsupported canonical value');
    return out;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalNativeJson).join(',')}]`;
  return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalNativeJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}
export async function nativeDigest(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
