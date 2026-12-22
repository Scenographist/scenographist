import { registerSceneRule, registerSceneSetting, paletteOf } from '../scene';
import { composeNativeWorld, NATIVE_COMPOSITION_KEY, nativeCompositionSchema, nativeRegenerationDiff } from './composition';

registerSceneSetting(NATIVE_COMPOSITION_KEY, nativeCompositionSchema, (previous, next) => {
  const proposed = composeNativeWorld(next).world;
  if (previous === undefined) {
    if (proposed.revision !== 0) throw new Error('A new native composition starts at revision 0');
    return;
  }
  const before = nativeCompositionSchema.parse(previous);
  const diff = nativeRegenerationDiff(before, proposed, before.revision);
  if (!diff.applicable) throw new Error('Review removed native part edits or material overrides before applying this composition');
});

registerSceneRule(NATIVE_COMPOSITION_KEY, scene => {
  const saved = scene.settings[NATIVE_COMPOSITION_KEY];
  if (saved === undefined) return [];
  try {
    const { instances } = composeNativeWorld(saved);
    const known = new Set(paletteOf(scene)?.materials.map(material => material.id) ?? []);
    for (const instance of instances) {
      for (const material of Object.values(instance.materialOverrides)) {
        if (material !== null && !known.has(material)) throw new Error(`Native instance ${instance.id} references unknown material ${material}`);
      }
    }
    return [];
  } catch (error) {
    return [{ code: 'invalid-reference', message: error instanceof Error ? error.message : 'Invalid native composition' }];
  }
});
