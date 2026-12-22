/** Pure parent-relative native composition; never writes the scene or a take. */
import { z } from 'zod';
import { canonicalNativeJson, compileNativeRecipe, nativeRecipeSchema } from './recipe';
export const NATIVE_COMPOSITION_KEY = 'native-composition';
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const vector = z.tuple([z.number().finite().min(-1e6).max(1e6),z.number().finite().min(-1e6).max(1e6),z.number().finite().min(-1e6).max(1e6)]);
const instance = z.object({id, definitionId: id.nullable(), parentId: id.nullable(),
  position: vector, rotation: vector, locked: z.boolean(),
  materialOverrides: z.record(z.string().min(1).max(256), id.nullable()),
  partEdits: z.record(z.string().min(1).max(256), z.object({
    name: z.string().trim().min(1).max(120),
    locked: z.boolean(),
  }).strict()).optional(),
}).strict();
export const nativeCompositionSchema = z.object({
  version: z.literal(1), units: z.literal('m'), id,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  definitions: z.array(nativeRecipeSchema).max(64), instances: z.array(instance).max(256),
}).strict();
export type NativeComposition = z.infer<typeof nativeCompositionSchema>;
export type Matrix = number[];
const identity = (): Matrix => [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
function multiply(a: Matrix, b: Matrix): Matrix {
  return Array.from({length:16},(_,i) => [0,1,2,3].reduce((v,k) => v+a[k*4+i%4]*b[Math.floor(i/4)*4+k],0));
}
function localMatrix(instance: NativeComposition['instances'][number]): Matrix {
  const [x,y,z] = instance.rotation.map(v => v*Math.PI/180);
  const [cx,sx,cy,sy,cz,sz] = [Math.cos(x),Math.sin(x),Math.cos(y),Math.sin(y),Math.cos(z),Math.sin(z)];
  // Rz · Ry · Rx, matching SOURCE_FRAME and the existing scene convention.
  return [cz*cy,sz*cy,-sy,0,
    cz*sy*sx-sz*cx,sz*sy*sx+cz*cx,cy*sx,0,
    cz*sy*cx+sz*sx,sz*sy*cx-cz*sx,cy*cx,0,
    ...instance.position,1];
}
export function composeNativeWorld(raw: unknown) {
  const world = nativeCompositionSchema.parse(raw);
  const definitions = new Map(world.definitions.map(d => [d.id,d]));
  const instances = new Map(world.instances.map(i => [i.id,i]));
  if (definitions.size !== world.definitions.length || instances.size !== world.instances.length) throw new Error('Duplicate native identity');
  const features = new Map(world.definitions.map(recipe =>
    [recipe.id, new Set(compileNativeRecipe(recipe).features.map(feature => feature.id))]));
  const resolved = new Map<string, { matrix: Matrix; depth: number }>();
  function resolve(id: string, ancestors = new Set<string>()): { matrix: Matrix; depth: number } {
    const cached = resolved.get(id); if (cached) return cached;
    const i = instances.get(id);
    if (!i) throw new Error(`Missing native parent: ${id}`);
    if (ancestors.has(id) || ancestors.size >= 64) throw new Error(`Cyclic or too-deep native ancestry: ${id}`);
    if (i.definitionId !== null && !definitions.has(i.definitionId)) throw new Error(`Missing native definition: ${i.definitionId}`);
    const featureIds = i.definitionId === null ? undefined : features.get(i.definitionId);
    if ([...Object.keys(i.materialOverrides), ...Object.keys(i.partEdits ?? {})].some(key => !featureIds?.has(key))) throw new Error(`Unknown native override feature: ${i.id}`);
    ancestors.add(id);
    const parent = i.parentId === null ? { matrix: identity(), depth: 0 } : resolve(i.parentId, ancestors);
    if (parent.depth >= 64) throw new Error(`Cyclic or too-deep native ancestry: ${id}`);
    const matrix = multiply(parent.matrix, localMatrix(i));
    if (matrix.some(n => !Number.isFinite(n) || Math.abs(n) > 1e8)) throw new Error('Native transform exceeds supported world bounds');
    const result = { matrix, depth: parent.depth + 1 };
    resolved.set(id, result);
    return result;
  }
  const projected = world.instances.map(i => ({...i, worldMatrix: resolve(i.id).matrix}));
  return {world, instances: projected};
}

/** ID-keyed preview with explicit removed edits. The caller must still use the
 * canonical owner/revision/operation-replay path before applying anything.
 */
export function nativeRegenerationDiff(previous: unknown, proposed: unknown, expectedRevision: number) {
  const before = composeNativeWorld(previous), after = composeNativeWorld(proposed);
  if (before.world.id !== after.world.id || before.world.revision !== expectedRevision || after.world.revision !== expectedRevision + 1) throw new Error('Stale native world revision');
  const next = new Map(after.instances.map(i => [i.id,i]));
  const old = new Map(before.instances.map(i => [i.id,i]));
  const definitionsChanged = canonicalNativeJson(before.world.definitions) !== canonicalNativeJson(after.world.definitions);
  const changed = before.instances.filter(i => canonicalNativeJson(i) !== canonicalNativeJson(next.get(i.id) ?? null) ||
    (i.definitionId !== null && canonicalNativeJson(before.world.definitions.find(d => d.id === i.definitionId)) !== canonicalNativeJson(after.world.definitions.find(d => d.id === i.definitionId) ?? null)));
  for (const row of changed) {
    const target = next.get(row.id);
    const unlocking = row.locked && target && !target.locked
      && canonicalNativeJson({ ...row, locked: false }) === canonicalNativeJson(target)
      && (row.definitionId === null || canonicalNativeJson(before.world.definitions.find(d => d.id === row.definitionId))
        === canonicalNativeJson(after.world.definitions.find(d => d.id === row.definitionId) ?? null));
    let at: typeof row | undefined = unlocking && row.parentId !== null ? old.get(row.parentId) : unlocking ? undefined : row;
    while (at) {if (at.locked) throw new Error(`Locked native instance or parent: ${at.id}`); at = at.parentId === null ? undefined : old.get(at.parentId);}
    at = next.get(row.id);
    while (at) {if (old.get(at.id)?.locked && !(unlocking && at.id === row.id)) throw new Error(`Locked native destination parent: ${at.id}`); at = at.parentId === null ? undefined : next.get(at.parentId);}
  }
  // New members under a locked ancestor are edits too, even if no old row moved.
  const added = after.instances.filter(i => !old.has(i.id));
  for (const row of added) {
    let at: typeof row | undefined = row;
    while (at) {if (old.get(at.id)?.locked) throw new Error(`Locked native instance or parent: ${at.id}`); at = at.parentId === null ? undefined : next.get(at.parentId);}
  }
  const beforeRecipes = new Map(before.world.definitions.map(definition => [definition.id, compileNativeRecipe(definition)]));
  const nextRecipes = new Map(after.world.definitions.map(definition => [definition.id, compileNativeRecipe(definition)]));
  const removedPartEdits: { instanceId: string; featureId: string }[] = [];
  for (const row of before.instances) {
    const target = next.get(row.id);
    const oldFeatures = row.definitionId === null ? [] : beforeRecipes.get(row.definitionId)!.features;
    const newFeatures = target?.definitionId == null ? [] : nextRecipes.get(target.definitionId)!.features;
    for (const [featureId, edit] of Object.entries(row.partEdits ?? {})) {
      const previous = oldFeatures.find(feature => feature.id === featureId);
      const proposed = newFeatures.find(feature => feature.id === featureId);
      if (!proposed) removedPartEdits.push({ instanceId: row.id, featureId });
      if (!edit.locked) continue;
      const nextEdit = target?.partEdits?.[featureId];
      const sameGeometry = proposed && canonicalNativeJson(previous) === canonicalNativeJson(proposed);
      if (!sameGeometry || !nextEdit || nextEdit.name !== edit.name ||
        target?.materialOverrides[featureId] !== row.materialOverrides[featureId]) {
        throw new Error(`Locked native part: ${row.id}/${featureId}`);
      }
    }
  }
  const removedOverrides = before.instances.flatMap(i => {
    const target = next.get(i.id);
    const features = new Set(target?.definitionId == null ? [] : compileNativeRecipe(after.world.definitions.find(d => d.id === target.definitionId)).features.map(f => f.id));
    return Object.keys(i.materialOverrides).filter(id => !features.has(id)).map(featureId => ({instanceId:i.id,featureId,materialId:i.materialOverrides[featureId]}));
  });
  return { changedIds: changed.filter(i => next.has(i.id)).map(i => i.id),
    addedIds: added.map(i => i.id), removedIds: before.instances.filter(i => !next.has(i.id)).map(i => i.id),
    removedOverrides, removedPartEdits, definitionsChanged, applicable: removedOverrides.length === 0 && removedPartEdits.length === 0, previewOnly: true as const };
}
