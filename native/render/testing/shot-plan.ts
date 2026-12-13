/** Fixture shot plans (#392): H2's 24-frame acceptance case and S12's 48-frame transition. */
import { COLOR_CONFIG, COLOR_CONFIG_DIGEST } from '../color';
import { RENDERER } from '../engine';
import { SHOT_RECIPE, type RecordedTrace, type ShotPlan } from '../shot';
import { fixtureTake } from './fixture';

export function h2Plan(engineDigest: string, over: Partial<ShotPlan> = {}) {
  const take = fixtureTake({ shot: true });
  const plan: ShotPlan = {
    recipe: SHOT_RECIPE, shotId: 'h2-crossing', take: { takeId: 'take-a', takeDigest: take.digest, sceneRevision: 7 }, camera: { id: 'cam-1', revision: 3 },
    rate: { num: 24, den: 1 }, frames: { first: 0, last: 23 }, boundary: 'frame-start', shutter: { angleDeg: 180, samples: 2 },
    lighting: [{ id: 'key-light', revision: 1 }], color: { configDigest: COLOR_CONFIG_DIGEST, display: COLOR_CONFIG.display, view: COLOR_CONFIG.view },
    render: { profile: 'preview', width: 320, height: 180, samples: 1, seed: 7 }, renderer: { ...RENDERER, engineDigest }, trace: null, ...over,
  };
  return { take, plan };
}

/** S12 Q1: a 48-frame, 24 fps transition with one recorded hold/release: Go for the hold at 0.5 s was recorded at 1.0 s. */
export function s12TransitionPlan(engineDigest: string) {
  const take = fixtureTake({ transition: true });
  const trace: RecordedTrace = { takeDigest: take.digest, inputs: [{ seq: 1, kind: 'go', cueId: 'cue-hold-b', tick: 352_800_000, wallMs: 1000 }] };
  const { plan } = h2Plan(engineDigest, {
    shotId: 's12-transition', take: { takeId: 'take-a', takeDigest: take.digest, sceneRevision: 7 }, frames: { first: 0, last: 47 },
    shutter: { angleDeg: 0, samples: 1 }, render: { profile: 'preview', width: 160, height: 90, samples: 1, seed: 7 }, trace,
  });
  return { take, plan };
}
