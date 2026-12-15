import assert from 'node:assert/strict';
import { FIT_INSIDE, openingFit } from '../../../shared/lens/arch/openings';
import type { SceneObject } from '../../../shared/scene';
const obj = (id: string, fields: Partial<SceneObject>): SceneObject => ({
  id, name: id, parentId: null, kind: 'box', group: 'set', role: 'platform',
  params: {}, position: { x: 0, y: 0, z: 0 }, size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'draft', asset: null, material: null,
  notes: null, visible: true, locked: false, provenance: 'exact', ...fields,
});

const offsets = [0, 0.0009, 0.001, 0.0011, 0.01];
const scenarios = ['end', 'centre', 'sill', 'head'] as const;
const origins = [[0, 0, 0], [4, 2, -3], [-19, -3, 18], [1000, 900, -1000]];
const evidence = Object.fromEntries(scenarios.map(kind => [kind, offsets.map(excess => {
  let inside = 0;
  let outside = 0;
  for (let step = 0; step < 41; step++) {
    const yaw = step * 8;
    const angle = yaw * Math.PI / 180;
    for (const [x, y, z] of origins) {
      const rotation = { x: 0, y: yaw, z: 0 };
      const wall = obj('wall', { kind: 'wall', position: { x, y: y + 1.4, z }, size: { width: 4, height: 2.8, depth: 0.2 }, rotation });
      const along = kind === 'end' ? 1.5 + excess : 0;
      const across = kind === 'centre' ? 0.1 + excess : 0;
      const centreHeight = kind === 'sill' ? 0.5 - excess : kind === 'head' ? 2.3 + excess : 0.5;
      const opening = obj('opening', {
        kind: 'opening', parentId: wall.id, rotation, size: { width: 1, height: 1, depth: 0.2 },
        position: {
          x: x + along * Math.cos(angle) + across * Math.sin(angle),
          y: y + centreHeight,
          z: z - along * Math.sin(angle) + across * Math.cos(angle),
        },
      });
      if (openingFit(opening, wall) === FIT_INSIDE) inside++;
      else outside++;
    }
  }
  return { excessMm: excess * 1_000, inside, outside };
})]));
for (const measurements of Object.values(evidence)) {
  assert.equal(measurements.reduce((count, row) => count + row.inside + row.outside, 0), 820);
  for (const row of measurements) {
    if (row.excessMm < 1) assert.equal(row.outside, 0);
    if (row.excessMm > 1) assert.equal(row.inside, 0);
  }
}
console.log(JSON.stringify({ placements: 3280, evidence }, null, 2));
