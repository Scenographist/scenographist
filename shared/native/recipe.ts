/** Scenographist-owned starter geometry. Metres, right-handed, +Y up.
 * This producer contract is independent of the pending full-fidelity take
 * manifest (#374). A successful compile is not fabrication certification.
 */
import { z } from 'zod';
import { isProductionKind, meshBounds, meshVolume, productionMeshes, productionParts, productionProblem, productionShapes, type ProductionMesh, type ProductionRecipe } from './production';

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
  // Exact production shapes (#1157).
  z.object({ ...common, kind: z.literal('truss'), ...productionShapes.truss }).strict(),
  z.object({ ...common, kind: z.literal('pipe'), ...productionShapes.pipe }).strict(),
  z.object({ ...common, kind: z.literal('drape'), ...productionShapes.drape }).strict(),
  z.object({ ...common, kind: z.literal('cyclorama'), ...productionShapes.cyclorama }).strict(),
  z.object({ ...common, kind: z.literal('deck'), ...productionShapes.deck }).strict(),
  z.object({ ...common, kind: z.literal('seating'), ...productionShapes.seating }).strict(),
  z.object({ ...common, kind: z.literal('led_panels'), ...productionShapes.led_panels }).strict(),
  z.object({ ...common, kind: z.literal('curved_screen'), ...productionShapes.curved_screen }).strict(),
]).superRefine((r, ctx) => {
  const problem = isProductionKind(r.kind) ? productionProblem(r as ProductionRecipe) : null;
  if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['depth'] });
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
/** The shape itself when it is more than a box; null for the starter boxes. */
export const nativeMeshes = (recipe: NativeRecipe): { part: string; mesh: ProductionMesh }[] | null =>
  isProductionKind(recipe.kind) ? productionMeshes(recipe as ProductionRecipe) : null;
/** Feature IDs without building any geometry. */
export function nativeFeatureIds(recipe: NativeRecipe): string[] {
  const parts = isProductionKind(recipe.kind) ? productionParts(recipe as ProductionRecipe) : recipe.kind === 'frame' ? ['left', 'right', 'bottom', 'top'] : ['body'];
  return parts.map(part => `native:${recipe.id}:${part}`);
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
  const meshes = nativeMeshes(recipe);
  if (meshes) {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const { part, mesh } of meshes) {
      const at = meshBounds(mesh);
      add(part, at.min.map((v, k) => (v + at.max[k]) / 2) as Vec3, at.max.map((v, k) => v - at.min[k]) as Vec3);
      for (const k of [0, 1, 2]) { min[k] = Math.min(min[k], at.min[k]); max[k] = Math.max(max[k], at.max[k]); }
    }
    return {
      evaluator: NATIVE_EVALUATOR, recipe, features, meshes, bounds: { min, max },
      volumeM3: meshes.reduce((v, m) => v + meshVolume(m.mesh), 0),
      provenance: 'authored' as const, fidelity: 'unreviewed' as const,
      notice: 'Authored parametric geometry; dimensions and fabrication remain subject to review.',
    };
  }
  if (recipe.kind === 'frame') {
    const x = (w - recipe.openingWidth) / 2, y = (h - recipe.openingHeight) / 2;
    add('left', [-(w - x) / 2, h / 2, 0], [x, h, d]);
    add('right', [(w - x) / 2, h / 2, 0], [x, h, d]);
    add('bottom', [0, y / 2, 0], [recipe.openingWidth, y, d]);
    add('top', [0, h - y / 2, 0], [recipe.openingWidth, y, d]);
  } else add('body', [0, h / 2, 0], [w, h, d]);
  return {
    evaluator: NATIVE_EVALUATOR, recipe, features, meshes: null,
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
