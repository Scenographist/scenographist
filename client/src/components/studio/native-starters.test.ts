import { Box3, Mesh, MeshStandardMaterial } from 'three';
import { expect, it } from 'vitest';
import { NATIVE_COMPOSITION_KEY, type NativeComposition } from '@shared/native/composition';
import { PARTS_MATERIALS_KEY, type Scene } from '@shared/scene';
import { nativeCompositionMeshes } from './native-starters';

it('renders the authored opening with a shared geometry and an instance-local colour', () => {
  const composition: NativeComposition = {
    version: 1, units: 'm', id: 'world', revision: 0,
    definitions: [{ id: 'frame', version: 1, units: 'm', revision: 0, name: 'Frame', kind: 'frame',
      width: 3, height: 2, depth: 0.1, openingWidth: 2, openingHeight: 1.5 }],
    instances: [
      { id: 'a', parentId: null, definitionId: 'frame', position: [10, 0, 5], rotation: [0, 90, 0], locked: false,
        materialOverrides: { 'native:frame:right': 'red' } },
      { id: 'b', parentId: null, definitionId: 'frame', position: [4, 0, 0], rotation: [0, 0, 0], locked: false, materialOverrides: {} },
    ],
  };
  const scene = {
    settings: {
      [NATIVE_COMPOSITION_KEY]: composition,
      [PARTS_MATERIALS_KEY]: { locked: false, materials: [{ id: 'red', name: 'Paint', color: '#ff0000', roughness: 0.5, metalness: 0 }] },
    },
  } as Scene;
  const root = nativeCompositionMeshes(scene)!;
  root.updateMatrixWorld(true);
  const [a, b] = root.children;
  expect(a.children).toHaveLength(4);
  const posts = [a, b].map(group => group.children.find(node => node.name === 'right') as Mesh);
  expect(posts[0].geometry).toBe(posts[1].geometry);
  expect((posts[0].material as MeshStandardMaterial).color.getHexString()).toBe('ff0000');
  expect((posts[1].material as MeshStandardMaterial).color.getHexString()).not.toBe('ff0000');
  const bounds = new Box3().setFromObject(a);
  expect(bounds.min.x).toBeCloseTo(9.95, 6);
  expect(bounds.min.z).toBeCloseTo(3.5, 6);
  expect(bounds.max.z).toBeCloseTo(6.5, 6);
  expect(bounds.max.y).toBeCloseTo(2, 6);
});
