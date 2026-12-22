import { composeNativeWorld } from '../native/composition';
import { nativeWorldPoint, type FrozenNativeManifest } from '../native/frozen-take';
import type { Vec3 } from '../native/recipe';
import { parseNativeCells, type NativeCells } from './manifest';

const CELL_EDGE_METRES = 16;
const CELL_LIMIT = 256;

function transformedBounds(local: { min: Vec3; max: Vec3 }, matrix: number[]) {
  const points = [local.min[0], local.max[0]].flatMap(x =>
    [local.min[1], local.max[1]].flatMap(y =>
      [local.min[2], local.max[2]].map(z => nativeWorldPoint(matrix, [x, y, z]))));
  return {
    min: [0, 1, 2].map(axis => Math.min(...points.map(point => point[axis]))) as Vec3,
    max: [0, 1, 2].map(axis => Math.max(...points.map(point => point[axis]))) as Vec3,
  };
}

/** Derive summaries using frozen metadata alone. Asset reads stay demand-driven. */
export function nativeCellsFromTake(manifest: FrozenNativeManifest): NativeCells {
  const { instances } = composeNativeWorld(manifest.composition);
  const definitions = new Map(manifest.definitions.map(definition => [definition.id, definition]));
  const details = instances.flatMap(instance => {
    if (instance.definitionId === null) return [];
    const definition = definitions.get(instance.definitionId);
    if (!definition) throw new Error(`Frozen definition is missing: ${instance.definitionId}`);
    return [{
      object: {
        id: instance.id,
        name: manifest.composition.definitions.find(recipe => recipe.id === definition.id)!.name,
        bounds: transformedBounds(definition.bounds, instance.worldMatrix),
      },
      mesh: definition.mesh,
    }];
  });
  if (!details.length) throw new Error('Native take has no cell geometry');
  const bottom = Math.min(...details.map(detail => detail.object.bounds.min[1]));
  const top = Math.max(...details.map(detail => detail.object.bounds.max[1]));
  const cells = new Map<string, NativeCells['cells'][number]>();
  const assets = new Map<string, NativeCells['assets'][number]>();
  for (const { object, mesh } of details) {
    const { min, max } = object.bounds;
    const x0 = Math.floor(min[0] / CELL_EDGE_METRES), x1 = Math.ceil(max[0] / CELL_EDGE_METRES);
    const z0 = Math.floor(min[2] / CELL_EDGE_METRES), z1 = Math.ceil(max[2] / CELL_EDGE_METRES);
    if ((x1 - x0) * (z1 - z0) > CELL_LIMIT) throw new Error('An instance spans too many native cells');
    assets.set(mesh.sha256, { sha256: mesh.sha256, byteLength: mesh.byteLength, key: mesh.sha256 });
    for (let x = x0; x < x1; x++) {
      for (let z = z0; z < z1; z++) {
        const id = `${x},${z}`;
        let cell = cells.get(id);
        if (!cell) {
          if (cells.size === CELL_LIMIT) throw new Error('The frozen world exceeds the native cell limit');
          cell = {
            id,
            bounds: {
              min: [x * CELL_EDGE_METRES, bottom, z * CELL_EDGE_METRES],
              max: [(x + 1) * CELL_EDGE_METRES, top, (z + 1) * CELL_EDGE_METRES],
            },
            objectIds: [],
            assetDigests: [],
          };
          cells.set(id, cell);
        }
        cell.objectIds.push(object.id);
        if (!cell.assetDigests.includes(mesh.sha256)) cell.assetDigests.push(mesh.sha256);
      }
    }
  }
  return parseNativeCells({
    version: 1,
    projectId: manifest.source.projectId,
    worldId: manifest.composition.id,
    worldRevision: manifest.source.sceneRevision,
    frame: 'metres/Y-up/right-handed',
    assets: Array.from(assets.values()),
    objects: details.map(detail => detail.object),
    cells: Array.from(cells.values()),
  });
}
