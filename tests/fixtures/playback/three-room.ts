/**
 * #380 synthetic fixture: a three-room exhibition with silent lighting cues.
 * Authored geometry only; no measured venue, sound or device data.
 */
import type { Scene } from '../../../shared/scene';
import { newExperience, EXPERIENCE_KEY } from '../../../shared/lens/experience/saved';
import { PLAYBACK_SETTINGS_KEY, type Score } from '../../../shared/playback/score';
import { framesToTicks, seconds } from '../../../shared/playback/ticks';

// Valid per-kind params, so the same scene can also be written through the real scene API (e2e).
const params: Record<string, object> = {
  lighting_position: { type: 'bar', label: 'Wash', length: 0.5, height: 3 },
  camera: { sensorFormat: 'Super 35', sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 35, focusDistance: 5, aperture: 2.8, aspect: '16:9' },
};
const box = (id: string, name: string, kind: string, x: number, asset: string | null = null) => ({
  id, name, parentId: null, kind, group: 'set', role: 'platform', params: params[kind] ?? {}, position: { x, y: 3, z: 0 }, size: { width: 0.5, height: 0.5, depth: 0.5 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset, material: null, notes: null, visible: true, locked: false, provenance: 'exact',
});
const room = (id: string, name: string, x0: number, x1: number) => ({ id, name, kind: 'experience' as const, outline: [{ x: x0, z: -3 }, { x: x1, z: -3 }, { x: x1, z: 3 }, { x: x0, z: 3 }], objectIds: [], notes: '' });

export function threeRoomScene(): Scene {
  const bounds = { width: 24, depth: 8, height: 6 };
  const plan = newExperience({ bounds }, 'exhibition-event');
  plan.zones = [room('room-a', 'Room A', -11, -5), room('room-b', 'Room B', -3, 3), room('room-c', 'Room C', 5, 11)];
  plan.routes = [{ id: 'route-visit', name: 'Visit', points: [{ x: -8, z: 0 }, { x: 0, z: 0 }, { x: 8, z: 0 }], targetWidthM: 1.2, assumedSpeedMps: null,
    waypointIds: ['wp-a', 'wp-b', 'wp-c'], segmentIds: ['seg-ab', 'seg-bc'], zoneIds: ['room-a', 'room-b', 'room-c'], stopIds: ['stop-a', 'stop-b', 'stop-c'] }];
  return {
    id: 'scene-three-room', projectId: 'project-fixture', title: 'Three-room exhibition', revision: 7, bounds,
    objects: [box('light-a', 'Wash A', 'lighting_position', -8), box('light-b', 'Wash B', 'lighting_position', 0), box('light-c', 'Wash C', 'lighting_position', 8),
      box('cam-1', 'Camera 1', 'camera', 0), box('screen-c', 'Screen C', 'box', 9, 'media/room-c-loop.mp4')],
    settings: { [EXPERIENCE_KEY]: plan },
  } as unknown as Scene;
}

const rate = { num: 25, den: 1 };
/** 60 s at 25 fps; a manual hold in room B, a zone cue in room C, and a looped section with a zone retrigger in room A. */
export function threeRoomScore(): Score {
  return {
    version: 1, frameRate: rate, durationTicks: seconds(60), loop: { start: seconds(40), end: seconds(50) },
    tracks: [
      { id: 'trk-light-a', target: { kind: 'light', id: 'light-a' }, param: 'intensity', base: 0 },
      { id: 'trk-light-b', target: { kind: 'light', id: 'light-b' }, param: 'intensity', base: 0 },
      { id: 'trk-light-c', target: { kind: 'light', id: 'light-c' }, param: 'intensity', base: 0 },
      { id: 'trk-gain-c', target: { kind: 'media', id: 'media/room-c-loop.mp4' }, param: 'gain', base: 0 },
    ],
    cues: [
      { id: 'cue-open', order: 0, trigger: { type: 'time', at: 0 }, changes: [{ trackId: 'trk-light-a', curve: 'linear', points: [{ at: seconds(2), value: 1 }] }] },
      { id: 'cue-tie-2', order: 5, trigger: { type: 'time', at: seconds(10) }, changes: [{ trackId: 'trk-light-b', curve: 'step', points: [{ at: 0, value: 0.2 }] }] },
      { id: 'cue-tie-1', order: 5, trigger: { type: 'time', at: seconds(10) }, changes: [{ trackId: 'trk-light-b', curve: 'step', points: [{ at: 0, value: 0.1 }] }] },
      { id: 'cue-tie-0', order: 1, trigger: { type: 'time', at: seconds(10) }, changes: [{ trackId: 'trk-light-b', curve: 'step', points: [{ at: 0, value: 0.05 }] }] },
      { id: 'cue-b-hold', label: 'Stop B fade', order: 0, trigger: { type: 'manual', at: seconds(20) }, changes: [{ trackId: 'trk-light-b', curve: 'linear', points: [{ at: framesToTicks(48, rate), value: 0.8 }] }] },
      { id: 'cue-c-enter', order: 0, trigger: { type: 'zone-entry', zoneId: 'room-c', after: 0, rearm: 'once' }, changes: [
        { trackId: 'trk-light-c', curve: 'step', points: [{ at: 0, value: 1 }] }, { trackId: 'trk-gain-c', curve: 'linear', points: [{ at: seconds(1), value: 0.6 }] }] },
      { id: 'cue-a-out', order: 0, trigger: { type: 'time', at: seconds(30) }, changes: [{ trackId: 'trk-light-a', curve: 'linear', points: [{ at: seconds(3), value: 0 }] }] },
      { id: 'cue-pulse', order: 0, trigger: { type: 'time', at: seconds(42) }, changes: [{ trackId: 'trk-light-a', curve: 'linear', points: [{ at: 0, value: 0.5 }, { at: seconds(1), value: 0 }] }] },
      { id: 'cue-a-again', order: 0, trigger: { type: 'zone-entry', zoneId: 'room-a', after: seconds(40), rearm: 'every-entry' }, changes: [{ trackId: 'trk-light-a', curve: 'step', points: [{ at: 0, value: 0.3 }, { at: seconds(2), value: 0 }] }] },
    ],
  };
}

export function scoredSnapshot(): Scene {
  const scene = threeRoomScene();
  return { ...scene, settings: { ...scene.settings, [PLAYBACK_SETTINGS_KEY]: threeRoomScore() } } as Scene;
}

/** Freeze a value and everything in it, so any write during a test throws. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const v of Object.values(value)) deepFreeze(v); }
  return value;
}
