import { Q1_FIXTURE } from '../../../shared/acceptance/q1-fixture';
import { PLAYBACK_SETTINGS_KEY, type Score } from '../../../shared/playback/score';
import { q1Score } from '../../../shared/playback/q1-trace';
import { SOUND_KEY, emptySoundLayout, placeEmitters, soundLayoutOf, type SoundLayout } from '../../../shared/sound/layout';
import type { Scene, SceneObjectInput, SceneOp } from '../../../shared/scene';
import { seedExhibition } from './second-revision';

const [speaker] = Q1_FIXTURE.emitters;

/** One emitter that follows the speaker. The stem is a synthetic reference: nothing here plays audio. */
export const soundLayout: SoundLayout = {
  ...emptySoundLayout(),
  emitters: [{
    kind: 'point', id: speaker.id, name: 'Gallery speaker', anchorObjectId: speaker.anchorObjectId,
    stem: { assetId: 'synthetic-stem', version: 1, sha256: '0'.repeat(64) },
    position: { x: 0, y: .25, z: 0 }, gainDb: -6, muted: false,
    distance: { refDistanceM: 1, maxDistanceM: 50, rolloff: 1 },
  }],
};

/** #150's transition. Studio's light target is the lighting position, so the light track names the bar that holds the key light. */
export function transitionScore(take: 'A' | 'B'): Score {
  const score = q1Score(take);
  return { ...score, tracks: score.tracks.map(track => track.target.kind === 'light' ? { ...track, target: { kind: 'light', id: 'gallery-bar' } } : track) };
}

/** Turned about all three axes and away from every mirror plane, so a wrong turn order, axis or sign moves its corners. */
export const turnedSign: SceneObjectInput = {
  id: 'turned-sign', parentId: null, name: 'Turned sign', group: 'set', role: '', kind: 'box', params: {},
  position: { x: 7, y: 3, z: 4 }, size: { width: 1.2, depth: .1, height: .6 }, rotation: { x: 20, y: 30, z: 40 },
  status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
};

/** The second-revision exhibition, with the #150 transition score and a placed emitter as take A authors them. */
export const seedFullExhibition = (): SceneOp[] => [
  ...seedExhibition().filter(op => !(op.type === 'set scene setting' && op.key === PLAYBACK_SETTINGS_KEY)),
  { type: 'add', object: turnedSign },
  { type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: transitionScore('A') },
  { type: 'set scene setting', key: SOUND_KEY, value: soundLayout },
];

/** Where the emitter really is: its offset in the frame of the object it follows. */
export function emitterPosition(scene: Pick<Scene, 'settings' | 'objects'>) {
  const layout = soundLayoutOf(scene);
  if (layout.state !== 'present') throw new Error('The take has no readable sound layout');
  const placed = placeEmitters(layout.layout, scene.objects).find(row => row.emitterId === speaker.id);
  if (placed?.state !== 'placed') throw new Error('The emitter is not placed');
  return placed.position;
}
