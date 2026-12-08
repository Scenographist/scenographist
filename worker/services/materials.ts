/** #23: pure helpers that turn palette actions into scene operation batches. */
import {
  materialUsage,
  effectiveMaterialKey,
  materialName,
  applyOps,
  SceneValidationError,
  paletteOf,
  PARTS_MATERIALS_KEY,
  type Scene,
  type SceneMaterial,
  type SceneOp,
} from "../../shared/scene";

import { defaultColor } from "../../shared/materials";
export { defaultColor } from "../../shared/materials";

/**
 * Create the palette: one record per distinct legacy material name, then
 * rewrite every surface to the record's id. One batch, one revision.
 */
export function initPaletteOps(scene: Scene): SceneOp[] {
  if (paletteOf(scene)) throw new Error("The scene already has a palette");
  const usage = materialUsage(scene);
  const materials: SceneMaterial[] = [...usage.keys()].map((name, i) => ({
    id: `mat-${i + 1}`,
    name,
    color: defaultColor(name),
    roughness: 0.7,
    metalness: 0,
  }));
  const ops: SceneOp[] = [
    {
      type: "set scene setting",
      key: PARTS_MATERIALS_KEY,
      value: { materials, locked: false },
    },
  ];
  materials.forEach((m, i) => {
    const name = [...usage.keys()][i];
    for (const s of usage.get(name)!.surfaces)
      ops.push({
        type: "set material",
        id: s.objectId,
        ...(s.partId ? { partId: s.partId } : {}),
        material: m.id,
      });
  });
  return ops;
}

/** Replace one material with another on every surface that uses it. */
export function replaceMaterialOps(
  scene: Scene,
  from: string,
  to: string | null,
){
  const palette = paletteOf(scene);
  if (palette && [from, to].some(key => key !== null && !palette.materials.some(m => m.id === key)))
    throw new SceneValidationError([{code:'unknown-material', message:'The selected material no longer exists in the scene palette', objectIds:[]}]);
  const use = materialUsage(scene).get(from);
  const ops: SceneOp[] = (from === to ? [] : use?.surfaces ?? []).map((s) => ({
    type: "set material",
    id: s.objectId,
    ...(s.partId ? { partId: s.partId } : {}),
    material: to,
  }));
  const next = applyOps(scene, ops);
  const affected = scene.objects.flatMap((object) => {
    const before = effectiveMaterialKey(scene, object), afterObject = next.objects.find(o => o.id === object.id)!;
    const after = effectiveMaterialKey(next, afterObject);
    return before === after ? [] : [{id:object.id, name:object.kind === 'part' ? String(object.params.name) : object.name, kind:object.kind, inherited:object.kind === 'part' && object.params.materialId === null, from:materialName(scene,before), to:materialName(next,after)}];
  });
  return { ops, changed: ops.length, revision:scene.revision, surfaces:ops.length ? use?.surfaces ?? [] : [], affected };
}
