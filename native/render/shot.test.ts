/**
 * #392 H2 shot specification: group 8 of the S07 checklist (71–80).
 * Fixture results only: CPU reference renderer, T1 through a local port of #397.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { renderFrame } from './frame';
import { frameTimes, holdsOf, planDigest, projectTickAt, SHOT_RECIPE, ShotError, shutterOffsets, validatePlan, type ShotPlan } from './shot';
import { readTake } from './take-manifest';
import { exactRate, framesToTicks, ticksToFrames, TICKS_PER_SECOND, TIMEBASE_SOURCE } from './timebase';
import { fixtureTake, SHOT_MOTION } from './testing/fixture';
import { h2Plan, s12TransitionPlan } from './testing/shot-plan';

const ENGINE = 'engine-a';
const h2 = (over: Partial<ShotPlan> = {}) => { const { take, plan } = h2Plan(ENGINE, over); return { take: readTake(take.bundle, take.digest), plan }; };
const FRAME = TICKS_PER_SECOND / 24; // 29,400,000

describe('71–80 Shot specification', () => {
  it('71: a versioned native shot recipe over still inputs, identified by its plan digest', () => {
    const { take, plan } = h2();
    assert.equal(plan.recipe, SHOT_RECIPE);
    assert.match(SHOT_RECIPE, /\/v1$/);
    validatePlan(plan, take);
    assert.equal(planDigest(plan), planDigest(h2().plan));
    assert.notEqual(planDigest(plan), planDigest({ ...plan, render: { ...plan.render, seed: 8 } }));
    assert.throws(() => validatePlan({ ...plan, recipe: 'scenographist.native-shot/v2' as typeof SHOT_RECIPE }), /Unknown shot recipe/);
  });
  it('72: pins camera and source version: another take, scene revision, camera revision or trace is refused', () => {
    const { take, plan } = h2();
    const b = fixtureTake({ take: 'B', shot: true });
    assert.throws(() => validatePlan(plan, readTake(b.bundle, b.digest)), /different take or source revision/);
    assert.throws(() => validatePlan({ ...plan, take: { ...plan.take, sceneRevision: 8 } }, take), /source revision/);
    assert.throws(() => validatePlan({ ...plan, camera: { id: 'cam-1', revision: 2 } }, take), /cam-1@2 is not in this take/);
    assert.throws(() => validatePlan({ ...plan, trace: { takeDigest: b.digest, inputs: [] } }, take), /different take/);
  });
  it('73: explicit fps and frame-start boundaries: frames 0–23 inclusive, frame i starts at i × 1/24 s', () => {
    const { take, plan } = h2({ shutter: { angleDeg: 0, samples: 1 } });
    const times = frameTimes(plan, take);
    assert.equal(times.length, 24);
    assert.deepEqual(times.slice(0, 3).map(t => [t.frameId, t.outputTick, t.timeSeconds, t.samples.map(s => s.projectTick)]), [
      ['h2-crossing.f00000', 0, '0/24', [0]], ['h2-crossing.f00001', FRAME, '1/24', [FRAME]], ['h2-crossing.f00002', 2 * FRAME, '2/24', [2 * FRAME]]]);
    assert.ok(exactRate({ num: 24000, den: 1001 }));
    assert.throws(() => validatePlan({ ...plan, rate: { num: 11, den: 1 } }), /does not fall on whole ticks/);
    assert.throws(() => validatePlan({ ...plan, frames: { first: 5, last: 4 } }), /first ≤ last/);
  });
  it('74: shutter bounds are checked against the frame interval', () => {
    const { plan } = h2();
    for (const shutter of [{ angleDeg: 361, samples: 2 }, { angleDeg: -1, samples: 1 }, { angleDeg: 0, samples: 2 }, { angleDeg: 180, samples: 0 }])
      assert.throws(() => validatePlan({ ...plan, shutter }), ShotError, JSON.stringify(shutter));
    assert.deepEqual(shutterOffsets(plan), [FRAME / 8, (3 * FRAME) / 8], '180°, 2 samples: midpoints of the two halves of the open half-frame');
    const full = shutterOffsets({ rate: plan.rate, shutter: { angleDeg: 360, samples: 4 } });
    assert.ok(full.every(o => o >= 0 && o < FRAME), '360° never samples the next frame');
    assert.equal(full.at(-1), (7 * FRAME) / 8);
  });
  it('75: pins lighting revisions, colour settings and the renderer build', () => {
    const { take, plan } = h2();
    assert.throws(() => validatePlan({ ...plan, lighting: [{ id: 'key-light', revision: 2 }] }, take), /lighting revisions differ/);
    assert.throws(() => validatePlan({ ...plan, color: { ...plan.color, view: 'Filmic' } }), /colour settings/);
    assert.throws(() => renderFrame(take, plan, 0, 'engine-b'), /not the shot's pinned build/);
  });
  it('76: T1 ticks become frame times deterministically, matching #397\'s published values', () => {
    assert.match(TIMEBASE_SOURCE, /#397/);
    // Values #397's ticks.ts defines: 705,600,000 ticks/s; one frame at 24, 25 and 24000/1001 fps.
    assert.equal(TICKS_PER_SECOND, 705_600_000);
    assert.equal(framesToTicks(1, { num: 24, den: 1 }), 29_400_000);
    assert.equal(framesToTicks(1, { num: 25, den: 1 }), 28_224_000);
    assert.equal(framesToTicks(1, { num: 24000, den: 1001 }), 29_429_400);
    assert.equal(ticksToFrames(29_399_999, { num: 24, den: 1 }), 0);
    assert.equal(ticksToFrames(29_400_000, { num: 24, den: 1 }), 1);
    const { take, plan } = h2();
    assert.deepEqual(frameTimes(plan, take), frameTimes(plan, take));
  });
  it('77: hold and release follow a recorded synthetic trace', () => {
    const { take: t, plan } = s12TransitionPlan(ENGINE), take = readTake(t.bundle, t.digest);
    assert.deepEqual(holdsOf(take, plan.trace), [{ cueId: 'cue-hold-b', tick: TICKS_PER_SECOND / 2, releaseOutputTick: TICKS_PER_SECOND }]);
    const ticks = frameTimes(plan, take).map(f => f.samples[0].projectTick);
    assert.deepEqual(ticks.slice(10, 27).map(x => x / FRAME), [10, 11, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 13, 14]);
    assert.equal(projectTickAt(TICKS_PER_SECOND - 1, holdsOf(take, plan.trace)), TICKS_PER_SECOND / 2, 'still held just before the recorded Go');
    // Without a Go, the hold lasts to the end of the shot.
    assert.ok(frameTimes({ ...plan, trace: { ...plan.trace!, inputs: [] } }, take).slice(12).every(f => f.samples[0].projectTick === TICKS_PER_SECOND / 2));
    // A Go recorded before project time reached the cue, or for an unknown cue, is refused.
    assert.throws(() => holdsOf(take, { ...plan.trace!, inputs: [{ ...plan.trace!.inputs[0], wallMs: 100 }] }), /before project time reached the cue/);
    assert.throws(() => validatePlan({ ...plan, trace: { ...plan.trace!, inputs: [{ ...plan.trace!.inputs[0], cueId: 'cue-x' }] } }, take), /unknown hold cue-x/);
  });
  it('78: the 24-frame acceptance case at 24 fps crosses the centre marker at frame 12', () => {
    const { take, plan } = h2();
    const x = (i: number) => renderFrame(take, plan, i, ENGINE).meta.landmarks;
    const [f11, f12, f13] = [x(11), x(12), x(13)];
    const marker = f12['centre-marker'].centroidX;
    assert.ok(Math.abs(marker - plan.render.width / 2) < 1.5, `marker centred: ${marker}`);
    assert.ok(Math.abs(f12['exhibit-2'].centroidX - marker) < 3, `frame 12: exhibit ${f12['exhibit-2'].centroidX} vs marker ${marker}`);
    assert.ok(f11['exhibit-2'].centroidX < marker - 8 && f13['exhibit-2'].centroidX > marker + 8, `frames 11/13 either side: ${f11['exhibit-2'].centroidX}, ${f13['exhibit-2'].centroidX}`);
    assert.equal(SHOT_MOTION.crossingSeconds * 24, 12);
  });
  it('79: S12\'s separate 48-frame transition renders locally; held frames are identical and the fade resumes on release', () => {
    const { take: t, plan } = s12TransitionPlan(ENGINE), take = readTake(t.bundle, t.digest);
    // Pixel digests: each file's header names its own frame, so held frames differ in bytes but not in pixels.
    const digests = Array.from({ length: 48 }, (_, i) => createHash('sha256').update(renderFrame(take, plan, i, ENGINE).linear).digest('hex'));
    assert.equal(digests.length, 48);
    assert.equal(new Set(digests.slice(12, 25)).size, 1, 'frames 12–24 hold one project time');
    assert.notEqual(digests[11], digests[12]);
    assert.notEqual(digests[24], digests[25]);
    assert.equal(new Set(digests).size, 48 - 12);
  });
  it('80: no off-by-one at the end: the last frame starts at 23/24 s and frame 24 is outside the shot', () => {
    const { take, plan } = h2();
    const times = frameTimes(plan, take), last = times.at(-1)!;
    assert.equal(last.index, 23);
    assert.equal(last.outputTick, 23 * FRAME);
    assert.ok(last.samples.every(s => s.outputTick < TICKS_PER_SECOND), 'every sample of the last frame is before 1 s');
    assert.equal((plan.frames.last - plan.frames.first + 1) * FRAME, TICKS_PER_SECOND, '24 frames are exactly one second');
    assert.throws(() => renderFrame(take, plan, 24, ENGINE), /outside 0–23/);
  });
});
