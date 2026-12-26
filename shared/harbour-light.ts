/**
 * The free sample (#362, #353): "Harbour light exhibition", three rooms in a
 * row, a measured opening between each pair, one visitor route and one stop per
 * room. Plain data in the formats every authored scene uses, so Plan, Rehearse,
 * Takes, Export and Review read it like any other scene. Synthetic: not a
 * surveyed venue. All lengths are metres, centred on the footprint.
 *
 * `HARBOUR_LIGHT_VERSION` names this content for the first-time designer study
 * (docs/studies/first-time-designer): change any value here and it needs a new
 * version, because results from different content are never compared.
 */
import type { Scene, SceneObject } from './scene';
import { EXPERIENCE_KEY, newExperience, type SavedExperiencePlan } from './lens/experience/saved';
import { PLAYBACK_SETTINGS_KEY, type Score } from './playback/score';
import { seconds } from './playback/ticks';

export const HARBOUR_LIGHT_VERSION = 'harbour-light/1';
/** The least scene the rooms fit in. */
export const HARBOUR_LIGHT_SIZE = { width: 18, depth: 8, height: 3 } as const;

const WALL = 0.2;
export const HARBOUR_ROOMS = [
  { id: 'arrival', name: 'Arrival', x: [-9, -3], z: [-4, 4] },
  { id: 'archive', name: 'Archive', x: [-3, 3.5], z: [-4, 4] },
  { id: 'reveal', name: 'Reveal', x: [3.5, 9], z: [-2, 4] },
] as const;
/** Doorways, centred on the wall between two rooms. */
export const HARBOUR_OPENINGS = [
  { id: 'opening-a', name: 'Opening A', wall: 'wall-a', x: -3, z: -0.5, width: 1.8 },
  { id: 'opening-b', name: 'Opening B', wall: 'wall-b', x: 3.5, z: 1, width: 2 },
] as const;
/** Waypoints in walking order; `stop` marks where the visitor pauses. */
export const HARBOUR_ROUTE: readonly { id: string; x: number; z: number; stop?: string }[] = [
  { id: 'way-in', x: -8, z: 3 },
  { id: 'way-arrival', x: -6.2, z: 1.4, stop: 'arrival' },
  { id: 'way-opening-a', x: -3, z: -0.5 },
  { id: 'way-archive', x: 0.3, z: -1, stop: 'archive' },
  { id: 'way-opening-b', x: 3.5, z: 1 },
  { id: 'way-reveal', x: 6.5, z: 1.2, stop: 'reveal' },
  { id: 'way-out', x: 8, z: -0.5 },
];
/** One silent light change per stop. The label is what Rehearse shows as its caption. */
const visit = [
  { room: 'arrival', at: 0, level: 0.3, reveal: 'conceal', label: 'Arrival stays dim', intent: 'Eyes settle in low light before the first exhibits', viewpoint: 'Facing Opening A' },
  { room: 'archive', at: 10, level: 0.6, reveal: 'hold', label: 'Archive light rises', intent: 'Read the harbour’s records under an even light', viewpoint: 'Facing the long wall, Opening B on the right' },
  { room: 'reveal', at: 20, level: 1, reveal: 'reveal', label: 'Harbour light at full', intent: 'The harbour light opens as the visitor clears Opening B', viewpoint: 'Just inside Opening B' },
] as const;

const object = (over: Pick<SceneObject, 'id' | 'name' | 'kind' | 'position' | 'size'> & Partial<SceneObject>): SceneObject => ({
  parentId: null, group: 'set', role: '', params: {}, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', provenance: 'exact',
  asset: null, material: null, notes: null, visible: true, locked: false, ...over,
});
const middle = ([a, b]: readonly [number, number]) => (a + b) / 2;

function objects(): SceneObject[] {
  const { height } = HARBOUR_LIGHT_SIZE;
  // Walls and openings run across the row of rooms, so they are turned 90° and
  // an opening's Length is its clear width.
  const across = { rotation: { x: 0, y: 90, z: 0 } };
  return [
    ...HARBOUR_ROOMS.map(room => object({ id: room.id, name: room.name, kind: 'volume', role: 'room',
      position: { x: middle(room.x), y: height / 2, z: middle(room.z) },
      size: { width: room.x[1] - room.x[0], depth: room.z[1] - room.z[0], height } })),
    ...HARBOUR_OPENINGS.flatMap(opening => [
      object({ id: opening.wall, name: opening.name.replace('Opening', 'Wall'), kind: 'wall', ...across,
        position: { x: opening.x, y: height / 2, z: 0 }, size: { width: 8, depth: WALL, height } }),
      object({ id: opening.id, name: opening.name, kind: 'opening', parentId: opening.wall, params: { type: 'door' }, ...across,
        position: { x: opening.x, y: 1.2, z: opening.z }, size: { width: opening.width, depth: WALL, height: 2.4 } }),
    ]),
    ...HARBOUR_ROOMS.map(room => object({ id: `light-${room.id}`, name: `${room.name} light bar`, group: 'lights', kind: 'lighting_position',
      params: { type: 'bar', label: `${room.name} bar`, length: 3, height: 2.8 },
      position: { x: middle(room.x), y: 2.8, z: middle(room.z) }, size: { width: 3, depth: 0.1, height: 0.1 } })),
  ];
}

function plan(bounds: Scene['bounds']): SavedExperiencePlan {
  const stops = visit.map(({ room }) => `stop-${room}`);
  return {
    ...newExperience({ bounds }, 'exhibition-event'),
    zones: HARBOUR_ROOMS.map(({ id, name, x, z }) => ({ id: `zone-${id}`, name, kind: 'experience', objectIds: [], notes: '',
      outline: [{ x: x[0], z: z[0] }, { x: x[1], z: z[0] }, { x: x[1], z: z[1] }, { x: x[0], z: z[1] }] })),
    routes: [{
      id: 'route-visitor', name: 'Visitor route', points: HARBOUR_ROUTE.map(({ x, z }) => ({ x, z })), targetWidthM: 1.2, assumedSpeedMps: null,
      waypointIds: HARBOUR_ROUTE.map(({ id }) => id), segmentIds: HARBOUR_ROUTE.slice(1).map(({ id }) => `to-${id}`),
      zoneIds: visit.map(({ room }) => `zone-${room}`), stopIds: stops,
      beats: visit.map((beat, i) => ({ stopId: stops[i], intent: beat.intent, viewpoint: beat.viewpoint, reveal: beat.reveal,
        durationTicks: null, cueId: `cue-${beat.room}`, skipToStopId: null, stepFreeAlternative: null })),
    }],
  };
}

const score = (): Score => ({
  version: 1, frameRate: { num: 25, den: 1 }, durationTicks: seconds(30), loop: null,
  tracks: visit.map(({ room }) => ({ id: `track-${room}`, target: { kind: 'light', id: `light-${room}` }, param: 'intensity', base: 0 })),
  cues: visit.map(({ room, at, level, label }, order) => ({ id: `cue-${room}`, label, order, stopId: `stop-${room}`,
    trigger: { type: 'time', at: seconds(at) }, changes: [{ trackId: `track-${room}`, curve: 'linear', points: [{ at: seconds(2), value: level }] }] })),
});

/** Objects and settings of a new copy. Deterministic, so a replay builds the same scene. */
export function harbourLight(bounds: Scene['bounds']): Pick<Scene, 'objects' | 'settings'> {
  return { objects: objects(), settings: { [EXPERIENCE_KEY]: plan(bounds), [PLAYBACK_SETTINGS_KEY]: score() } };
}
