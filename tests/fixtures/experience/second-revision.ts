import museum from './museum.json' with { type: 'json' };
import { Q1_FIXTURE } from '../../../shared/acceptance/q1-fixture';
import { experienceOp, savedExperienceSchema } from '../../../shared/lens/experience/saved';
import { compileNativeRecipe } from '../../../shared/native/recipe';
import { PLAYBACK_SETTINGS_KEY, type Score } from '../../../shared/playback/score';
import { seconds } from '../../../shared/playback/ticks';
import type { SceneObjectInput, SceneOp } from '../../../shared/scene';

export const exhibitionBounds = museum.scene.bounds;
export const exhibitionTitle = 'Three-room exhibition';
export const stopIds = ['visit-arrival', 'visit-gallery-first', 'visit-dwell', 'visit-gallery-return'];
export const exhibitionPlan = () => savedExperienceSchema.parse({
  ...museum.plan,
  venue: [{ x: -10, z: -6 }, { x: 10, z: -6 }, { x: 10, z: 6 }, { x: -10, z: 6 }],
  routes: museum.plan.routes.map(route => ({
    ...route, zoneIds: [...Q1_FIXTURE.route.visits], stopIds,
    waypointIds: route.points.map((_, i) => 'waypoint-' + i),
    segmentIds: route.points.slice(1).map((_, i) => 'segment-' + i),
  })),
});

const block = (id: string, over: Partial<SceneObjectInput>): SceneObjectInput => ({
  id, parentId: null, name: id, group: 'set', role: '', kind: 'box', params: {},
  position: { x: 0, y: 1, z: 3 }, size: { width: 1, depth: 0.1, height: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, ...over,
});

export const apertureVolume = (width: number) => compileNativeRecipe({
  version: 1, units: 'm', id: 'display-frame', revision: 0, name: 'Display frame', kind: 'frame',
  width: 3, height: 2, depth: 0.1, openingWidth: width, openingHeight: 1.5,
}).volumeM3;

const score: Score = {
  version: 1, frameRate: { num: 24, den: 1 }, durationTicks: seconds(3), loop: null,
  tracks: [{ id: 'reveal-track', target: { kind: 'light', id: 'gallery-bar' }, param: 'intensity', base: 0 }],
  cues: [{ id: 'reveal-cue', stopId: stopIds[3], label: 'Gallery reveal on return', order: 0, trigger: { type: 'manual', at: seconds(.25) },
    changes: [{ trackId: 'reveal-track', curve: 'linear', points: [{ at: seconds(2), value: 1 }] }] }],
};

export function seedExhibition(): SceneOp[] {
  const objects = museum.scene.objects.map(({ provenance: _provenance, ...object }) => object) as SceneObjectInput[];
  const special: SceneObjectInput[] = [
    block('display-frame', { name: 'Display frame', kind: 'wall', size: { width: 3, depth: 0.1, height: 2 } }),
    block('opening', { name: 'Display aperture', kind: 'opening', parentId: 'display-frame',
      params: { type: 'window' }, size: { width: 2, depth: 0.1, height: 1.5 } }),
    block('cam-1', { kind: 'camera', name: 'Gallery camera', size: { width: 0.3, depth: 0.3, height: 0.3 },
      position: { x: 0, y: 1.5, z: 5 }, params: { sensorFormat: 'Full frame', sensorWidth: 36, sensorHeight: 24, focalLength: 50, focusDistance: 3, aperture: 2.8, aspect: '16:9' } }),
    block('gallery-bar', { kind: 'lighting_position', name: 'Gallery bar', position: { x: 0, y: 3, z: 3 },
      size: { width: 2, depth: 0.2, height: 0.2 }, params: { type: 'bar', label: 'Gallery bar', length: 2, height: 3 } }),
    block('key-light', { kind: 'fixture', name: 'Gallery key', position: { x: 0, y: 3, z: 3 },
      size: { width: 0.3, depth: 0.3, height: 0.4 }, params: { type: 'profile', mode: 'Dimmer', channel: 1, universe: 1, address: 1,
        colour: '#ffffff', purpose: 'Gallery return', positionId: null, offset: 0, focus: { x: 0, y: 1, z: 3 }, beamAngle: 30 } }),
  ];
  return [
    ...[...objects, ...special].map(object => ({ type: 'add' as const, object })),
    experienceOp(exhibitionPlan()),
    { type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score },
  ];
}
