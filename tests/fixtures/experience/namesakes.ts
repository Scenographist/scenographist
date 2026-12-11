import type { Scene } from '../../../shared/scene';
import { newExperience, type SavedExperiencePlan } from '../../../shared/lens/experience/saved';
const square = (x: number, z: number) => [{ x, z }, { x: x + 2, z }, { x: x + 2, z: z + 2 }, { x, z: z + 2 }];
/**
 * Three rooms, two of them both labelled "Gallery" (zone-a, zone-b), a revisit of
 * zone-a and two routes both named "Tour". Authored geometry, synthetic data.
 */
export function namesakePlan(scene: Pick<Scene, 'bounds'>): SavedExperiencePlan {
  const plan = newExperience(scene, 'experiential');
  plan.zones = [
    { id: 'zone-a', name: 'Gallery', kind: 'experience', outline: square(-7, -3), objectIds: [], notes: '' },
    { id: 'zone-b', name: 'Gallery', kind: 'experience', outline: square(-1, -3), objectIds: [], notes: '' },
    { id: 'zone-exit', name: 'Exit', kind: 'experience', outline: square(5, -3), objectIds: [], notes: '' },
  ];
  plan.routes = [
    { id: 'route-1', name: 'Tour', points: [{ x: -6, z: -2 }, { x: 0, z: -2 }, { x: 6, z: -2 }, { x: -6, z: -2 }], waypointIds: ['w1', 'w2', 'w3', 'w4'], segmentIds: ['g1', 'g2', 'g3'],
      zoneIds: ['zone-a', 'zone-b', 'zone-exit', 'zone-a'], stopIds: ['stop-a', 'stop-b', 'stop-exit', 'stop-a2'], targetWidthM: 1, assumedSpeedMps: null },
    { id: 'route-2', name: 'Tour', points: [{ x: 6, z: -2 }, { x: -6, z: -2 }], waypointIds: ['v1', 'v2'], segmentIds: ['h1'],
      zoneIds: ['zone-exit', 'zone-b', 'zone-a'], stopIds: ['r2-exit', 'r2-b', 'r2-a'], targetWidthM: 1, assumedSpeedMps: null },
  ];
  return plan;
}
