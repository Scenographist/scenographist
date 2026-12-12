import { describe, expect, it } from 'vitest';
import { Playback } from '../../shared/playback/engine';
import { HOLD_SECONDS, Q1_GAIN_TRACK, Q1_IDS, q1Score, q1Trace, sampleOf, traceDigest } from '../../shared/playback/q1-trace';
import { canonicalJson, sha256 } from '../../shared/playback/targets';
import { deepFreeze } from '../../tests/fixtures/playback/three-room';
import golden from '../../tests/fixtures/playback/q1-trace-a.json';

// Hand-written expectations (not computed by the code under test):
// 24 fps → 29,400,000 ticks per frame; 48 kHz → 14,700 ticks per sample, 2,000 samples per frame.
// Take A holds at 1 s = tick 705,600,000 = frame 24 = sample 48,000; B at 2 s = 1,411,200,000 = frame 48 = sample 96,000.
const PER_FRAME = 29_400_000;

describe('#150 Q1 shared playback proof (engine fixture; not a receiver pass)', () => {
  it('81: uses S12\'s canonical Q1 fixture IDs and rates (#424 q1-three-room/1 at 3a5fbf0)', () => {
    expect(Q1_IDS).toEqual({
      fixtureVersion: 'q1-three-room/1', sceneId: 'authored-museum', light: 'key-light', track: 'trk-key-fade', cue: 'cue-hold-b',
      rate: { num: 24, den: 1 }, frames: { first: 0, last: 47 }, audioSampleRate: 48000, bShiftSeconds: 1,
      takes: { A: { takeId: 'take-a', sceneRevision: 7 }, B: { takeId: 'take-b', sceneRevision: 8 } },
      emitter: { id: 'emitter-speaker', anchorObjectId: 'speaker' },
    });
  });

  it('82: one hold and release produce hold → cue → end at the expected ticks', async () => {
    const t = await q1Trace('A');
    expect(t.inputs).toEqual([{ seq: 1, tick: 0, kind: 'play' }, { seq: 2, tick: 705_600_000, kind: 'go' }]);
    expect(t.events).toEqual([
      { type: 'hold', cueId: 'cue-hold-b', tick: 705_600_000, frame: 24, sample: 48_000 },
      { type: 'cue', cueId: 'cue-hold-b', tick: 705_600_000, frame: 24, sample: 48_000 },
      { type: 'end', cueId: null, tick: 4_233_600_000, frame: 144, sample: 288_000 },
    ]);
    expect(t.releaseTick).toBe(705_600_000);
  });

  it('83: exported ticks carry no wall time; hold length and display rate do not change a byte', async () => {
    const a = await q1Trace('A', { holdWallMs: 2500, displayHz: 60 });
    const b = await q1Trace('A', { holdWallMs: 400, displayHz: 90 });
    const c = await q1Trace('A', { holdWallMs: 10_000, displayHz: 144 });
    expect(canonicalJson(b)).toBe(canonicalJson(a));
    expect(canonicalJson(c)).toBe(canonicalJson(a));
    expect(canonicalJson(a)).not.toMatch(/wall|Ms"|Hz"/);
  });

  it('84: authored and replayed light values agree at every checkpoint', async () => {
    const t = await q1Trace('A');
    // Authored: a linear 0 → 1 fade over 48 frames from the release, so frame f is f/48 and 1 from frame 48.
    const authored = (f: number) => Math.min(1, f / 48);
    expect(t.checkpoints.map((c) => c.light)).toEqual(Array.from({ length: 49 }, (_, f) => authored(f)));
    expect([0, 12, 24, 36, 47, 48].map((f) => t.checkpoints[f].light)).toEqual([0, 0.25, 0.5, 0.75, 47 / 48, 1]);
    // Replayed: a fresh transport given only the logged inputs at their ticks, sampling as time passes.
    const ticks = t.checkpoints.map((c) => c.tick);
    const pb = new Playback(q1Score('A'), ticks);
    for (const input of t.inputs) {
      pb.advance(input.tick - pb.tick);
      expect(pb.tick).toBe(input.tick);
      pb.apply({ kind: input.kind as 'play' | 'go' });
    }
    pb.advance(Number.MAX_SAFE_INTEGER);
    const replayed = ticks.map((k) => pb.samples.get(`0@${k}`)!.find((v) => v.trackId === 'trk-key-fade')!.value);
    expect(replayed).toEqual(t.checkpoints.map((c) => c.light));
  });

  it('85: a silent manual preview completes the same sequence with audio fields absent', async () => {
    const sound = await q1Trace('A');
    const silent = await q1Trace('A', { audio: false });
    const strip = (e: { type: string; cueId: string | null; tick: number; frame: number }) => [e.type, e.cueId, e.tick, e.frame];
    expect(silent.events.map(strip)).toEqual(sound.events.map(strip));
    expect(silent.checkpoints.map((c) => [c.tick, c.light])).toEqual(sound.checkpoints.map((c) => [c.tick, c.light]));
    expect(silent.checkpoints.every((c) => c.sample === null && c.gain === null)).toBe(true);
    expect(silent.events.every((e) => e.sample === null)).toBe(true);
    expect(silent.limits).toContain('Silent preview: no audio clock, so sample offsets and gain are not reported.');
  });

  it('86: S10 audio sync offsets: release at sample 48,000, then 2,000 samples per frame, gain following the cue', async () => {
    const t = await q1Trace('A');
    expect(t.checkpoints.map((c) => c.sample)).toEqual(Array.from({ length: 49 }, (_, f) => 48_000 + 2_000 * f));
    expect(t.checkpoints.map((c) => c.gain)).toEqual(t.checkpoints.map((c) => c.light));
    expect(sampleOf(14_700)).toBe(1);
    expect(() => sampleOf(14_701)).toThrow('Tick 14701 is not on a 48000 Hz sample');
  });

  it('87: S07 renderer sample times: 48 whole frames from the release, one tick per frame start', async () => {
    const t = await q1Trace('A');
    const transition = t.checkpoints.slice(0, 48);
    expect(transition.map((c) => c.transitionFrame)).toEqual(Array.from({ length: 48 }, (_, f) => f));
    expect(transition.map((c) => c.tick)).toEqual(Array.from({ length: 48 }, (_, f) => 705_600_000 + PER_FRAME * f));
    expect(transition.map((c) => c.frame)).toEqual(Array.from({ length: 48 }, (_, f) => 24 + f));
    expect(transition.every((c) => Number.isInteger(c.frame))).toBe(true);
  });

  it('88: take B retimes the cue by 1 s (24 frames, 48,000 samples) without changing frozen A', async () => {
    const frozenA = deepFreeze(q1Score('A'));
    const scoreA = await sha256(canonicalJson(frozenA));
    const a = await q1Trace('A');
    const before = await traceDigest(a);
    const b = await q1Trace('B');
    expect([HOLD_SECONDS.A, HOLD_SECONDS.B]).toEqual([1, 2]);
    expect([b.releaseTick - a.releaseTick, b.events[1].frame - a.events[1].frame, b.events[1].sample! - a.events[1].sample!]).toEqual([705_600_000, 24, 48_000]);
    expect(b.checkpoints.map((c) => c.light)).toEqual(a.checkpoints.map((c) => c.light));
    expect(b.scoreDigest).not.toBe(a.scoreDigest);
    expect(await sha256(canonicalJson(frozenA))).toBe(scoreA);
    expect(a.scoreDigest).toBe(scoreA);
    expect(await traceDigest(await q1Trace('A'))).toBe(before);
    expect([a.fixture.takeId, a.fixture.sceneRevision, b.fixture.takeId, b.fixture.sceneRevision]).toEqual(['take-a', 7, 'take-b', 8]);
  });

  it('89: records fixture IDs and limits; it says what it is not', async () => {
    const t = await q1Trace('A');
    expect(t.kind).toBe('fixture');
    expect(t.fixture.ids).toEqual(['key-light', 'trk-key-fade', 'cue-hold-b', 'emitter-speaker', Q1_GAIN_TRACK]);
    expect(t.limits).toEqual([
      'Engine fixture run in a test process: not a receiver, renderer, audio device or person.',
      'Wall time, display rate and operator hold length are excluded by design.',
      "The take digest awaits S05's frozen-take manifest (#374); scoreDigest identifies the score only.",
      'trk-emitter-speaker-gain is a proposed ID for the emitter gain lane, open to S10 (#387).',
    ]);
  });

  it('90: the committed local trace for Q1 matches a fresh run byte for byte', async () => {
    const fresh = await q1Trace('A');
    expect(canonicalJson(golden)).toBe(canonicalJson(fresh));
    expect(await traceDigest(golden as Awaited<ReturnType<typeof q1Trace>>)).toBe(await traceDigest(fresh));
  });
});
