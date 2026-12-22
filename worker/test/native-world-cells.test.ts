import { expect, it } from 'vitest';
import { nativeCellsFromTake } from '../../shared/native-cells/frozen-world';
import { cellsAtPoint } from '../../shared/native-cells/manifest';
import type { NativeComposition } from '../../shared/native/composition';
import { buildFrozenNativeTake } from '../../shared/native/frozen-take';

const source = { projectId: 'project', sceneId: 'scene', takeId: 'take', sceneRevision: 29 };
const definition = {
  id: 'panel', name: 'Panel', version: 1, units: 'm', revision: 0,
  kind: 'panel', width: 2, height: 2, depth: 1,
} as const;
function composition(instances: NativeComposition['instances']): NativeComposition {
  return { id: 'world', version: 1, units: 'm', revision: 0, definitions: [definition], instances };
}

it('partitions 256 instances deterministically with one shared GLB and no duplicate identity', async () => {
  const instances = Array.from({ length: 256 }, (_, i) => ({
    id: `panel-${i.toString().padStart(3, '0')}`, parentId: null, definitionId: definition.id,
    position: [8 + (i % 16) * 16, 0, 8 + Math.floor(i / 16) * 16] as [number, number, number],
    rotation: [0, 90, 0] as [number, number, number], locked: false, materialOverrides: {},
  }));
  const sealed = await buildFrozenNativeTake(source, composition(instances), []);
  const reversed = await buildFrozenNativeTake(source, composition([...instances].reverse()), []);
  const cells = nativeCellsFromTake(sealed.manifest);
  expect(sealed.digest).toBe(reversed.digest);
  expect(cells).toEqual(nativeCellsFromTake(reversed.manifest));
  expect(cells.cells).toHaveLength(256);
  expect(cells.objects).toHaveLength(256);
  expect(cells.assets).toHaveLength(1);
  expect(cells.cells.every(cell => cell.assetDigests.length === 1 && cell.objectIds.length === 1)).toBe(true);
  expect(cellsAtPoint(cells, [16, 1, 8])).toEqual(['1,0']);
  const more = composition(instances.map((instance, i) => i === 0
    ? { ...instance, position: [17 * 16, 0, 8] } : instance));
  const overflow = await buildFrozenNativeTake(source, more, []);
  expect(() => nativeCellsFromTake(overflow.manifest)).toThrow('exceeds the native cell limit');
});

it('retains one cross-boundary identity using the transformed full extents', async () => {
  const sealed = await buildFrozenNativeTake(source, composition([{
    id: 'spans', parentId: null, definitionId: definition.id,
    position: [16, 0, 8], rotation: [0, 90, 0], locked: false, materialOverrides: {},
  }]), []);
  const cells = nativeCellsFromTake(sealed.manifest);
  expect(cells.objects[0].bounds).toEqual({ min: [15.5, 0, 7], max: [16.5, 2, 9] });
  expect(cells.cells.map(cell => cell.objectIds)).toEqual([['spans'], ['spans']]);
  expect(cells.assets).toHaveLength(1);
});

it('rejects over-deep ancestry even when parents already have cached transforms', async () => {
  const instances = Array.from({ length: 65 }, (_, i) => ({
    id: `group-${i}`, parentId: i === 0 ? null : `group-${i - 1}`, definitionId: definition.id,
    position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number],
    locked: false, materialOverrides: {},
  }));
  await expect(buildFrozenNativeTake(source, composition(instances), [])).rejects.toThrow('too-deep native ancestry');
});
