import type { Scene } from '../../../shared/scene';
import { newExperience } from '../../../shared/lens/experience/saved';
/** Authored geometry, not a measured venue or behavioral/safety prediction. */
export function savedPreset(scene: Pick<Scene, 'bounds'>) {
    const plan = newExperience(scene, 'experiential');
    plan.venue = [{ x: -8, z: -4 }, { x: 8, z: -4 }, { x: 8, z: 4 }, { x: 2, z: 4 }, { x: 2, z: 0 }, { x: -2, z: 0 }, { x: -2, z: 4 }, { x: -8, z: 4 }];
    plan.zones = [
        { id: 'zone-entry', name: 'Entry', kind: 'experience', outline: [{ x: -7, z: -3 }, { x: -5, z: -3 }, { x: -5, z: -1 }, { x: -7, z: -1 }], objectIds: [], notes: 'Authored arrival' },
        { id: 'zone-immersive-exit', name: 'Immersive room / Exit', kind: 'experience', outline: [{ x: 5, z: -3 }, { x: 7, z: -3 }, { x: 7, z: -1 }, { x: 5, z: -1 }], objectIds: [], notes: 'Dwell intent is unspecified' },
    ];
    plan.routes = [{ id: 'route-journey', name: 'Visitor journey', points: [{ x: -6, z: -2 }, { x: -4, z: 2 }, { x: 4, z: 2 }, { x: 6, z: -2 }], waypointIds: ['arrival', 'west', 'east', 'exit'], segmentIds: ['approach', 'across-notch', 'departure'], zoneIds: ['zone-entry', 'zone-immersive-exit', 'zone-entry'], stopIds:['stop-arrival','stop-immersive','stop-return'],targetWidthM: 1, assumedSpeedMps: null }];
    return plan;
}
