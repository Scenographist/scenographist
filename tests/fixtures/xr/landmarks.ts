/**
 * #384 synthetic landmarks: (0,0,0), (0,0,-2) and (3,0,-2) m on one walkable
 * floor, with a desktop review viewpoint at each. Authored numbers only.
 */
import type { Scene } from '../../../shared/scene';
import { EXPERIENCE_KEY, newExperience } from '../../../shared/lens/experience/saved';
import type { XrViewpoint } from '../../../shared/xr/navigation';
import { vec } from '../../../shared/xr/space';

export const LANDMARKS = [vec(0, 0, 0), vec(0, 0, -2), vec(3, 0, -2)] as const;

export function landmarkViewpoints(): XrViewpoint[] {
  return [
    { id: 'vp-origin', name: 'Origin', position: vec(0, 1.6, 0), target: vec(0, 1.6, -2) },
    { id: 'vp-north', name: 'North', position: vec(0, 1.6, -2), target: vec(3, 1.6, -2) },
    { id: 'vp-east', name: 'East', position: vec(3, 1.6, -2), target: vec(0, 1.6, 0) },
  ];
}

export function landmarkScene(): Scene {
  const bounds = { width: 10, depth: 8, height: 4 };
  const plan = newExperience({ bounds }, 'exhibition-event');
  plan.zones = [{ id: 'hall', name: 'Hall', kind: 'experience', outline: [{ x: -2, z: -4 }, { x: 5, z: -4 }, { x: 5, z: 2 }, { x: -2, z: 2 }], objectIds: [], notes: '' }];
  plan.routes = [];
  return {
    id: 'scene-landmarks', projectId: 'project-fixture', title: 'Landmarks', revision: 3, bounds,
    objects: [{ id: 'plinth', name: 'Plinth', parentId: null, kind: 'box', group: 'set', role: 'platform', params: {}, position: { x: 1.5, y: 0.5, z: -1 },
      size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, provenance: 'exact' }],
    settings: { [EXPERIENCE_KEY]: plan },
  } as unknown as Scene;
}
