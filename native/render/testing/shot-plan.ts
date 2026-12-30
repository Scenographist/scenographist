/** Fixture shot plans (#392): H2's 24-frame acceptance case and S12's 48-frame transition. */
import { COLOR_CONFIG, COLOR_CONFIG_DIGEST } from '../color';
import { RENDERER } from '../engine';
import { SHOT_RECIPE, type RecordedTrace, type ShotPlan } from '../shot';
import { TICKS_PER_SECOND } from '../timebase';
import { frozenFixture, REVISION } from './fixture';

const revision = REVISION.A;
/** The plan alone, for a take that is known by its digest. */
export const planFor = (takeDigest: string, engineDigest: string, over: Partial<ShotPlan> = {}): ShotPlan => ({
  recipe: SHOT_RECIPE, shotId: 'h2-crossing', take: { takeId: 'take-a', takeDigest, sceneRevision: revision }, camera: { id: 'cam-1', revision },
  rate: { num: 24, den: 1 }, frames: { first: 0, last: 23 }, boundary: 'frame-start', shutter: { angleDeg: 180, samples: 2 },
  lighting: [{ id: 'beacon-light', revision }, { id: 'key-light', revision }], color: { configDigest: COLOR_CONFIG_DIGEST, display: COLOR_CONFIG.display, view: COLOR_CONFIG.view },
  render: { profile: 'preview', width: 320, height: 180, samples: 1, seed: 7 }, renderer: { ...RENDERER, engineDigest }, trace: null, ...over,
});
export async function h2Plan(engineDigest: string, over: Partial<ShotPlan> = {}) {
  const take = await frozenFixture({ shot: true });
  return { take, plan: planFor(take.digest, engineDigest, over) };
}

/** S12 Q1: a 48-frame, 24 fps transition with one recorded hold/release: Go for the hold at 0.5 s was recorded at 1.0 s. */
export async function s12TransitionPlan(engineDigest: string) {
  const take = await frozenFixture({ transition: true });
  const trace: RecordedTrace = { takeDigest: take.digest, inputs: [{ seq: 1, kind: 'go', cueId: 'cue-hold', tick: TICKS_PER_SECOND / 2, wallMs: 1000 }] };
  return { take, plan: planFor(take.digest, engineDigest, {
    shotId: 's12-transition', frames: { first: 0, last: 47 }, shutter: { angleDeg: 0, samples: 1 }, render: { profile: 'preview', width: 160, height: 90, samples: 1, seed: 7 }, trace,
  }) };
}
