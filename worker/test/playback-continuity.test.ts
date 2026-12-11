import { describe, expect, it } from 'vitest';
import { Playback, Recorder, sampleTracks, type PlaybackEvent } from '../../shared/playback/engine';
import { formatTimecode, reopenPin } from '../../shared/playback/authoring';
import { makeRecord, replay } from '../../shared/playback/replay';
import type { Score } from '../../shared/playback/score';
import { manifestFromSnapshot } from '../../shared/playback/targets';
import { framesToTicks, msToTicks, seconds, TICKS_PER_SECOND } from '../../shared/playback/ticks';
import { venueClock, venueInstant } from '../../shared/playback/venue';
import { scoredSnapshot, threeRoomScene, threeRoomScore } from '../../tests/fixtures/playback/three-room';

const cues = (events: PlaybackEvent[]) => events.flatMap((e) => (e.type === 'cue' ? [[e.cueId, e.tick, e.pass] as const] : []));
const light = (score: Score, tick: number): Score => ({
  version: 1, frameRate: { num: 30000, den: 1001 }, durationTicks: tick, loop: null,
  tracks: [{ id: 'trk', target: { kind: 'light', id: 'light-a' }, param: 'intensity', base: 0 }], cues: [],
  ...score,
});

describe('#380 playback continuity', () => {
  it('fires cues on exact integer ticks at 30000/1001 when driven by 60 Hz display frames', () => {
    const rate = { num: 30000, den: 1001 };
    const frames = [1, 299, 17_982]; // 17,982 frames ≈ 10 minutes of NTSC video
    const score = light({ cues: frames.map((f, i) => ({ id: `cue-${f}`, order: i, trigger: { type: 'time' as const, at: framesToTicks(f, rate) }, changes: [] })) } as unknown as Score, framesToTicks(18_000, rate));
    for (const f of frames) expect(Number.isSafeInteger(framesToTicks(f, rate))).toBe(true);
    const pb = new Playback(score); pb.apply({ kind: 'play' });
    const step = msToTicks(1000 / 60);
    while (pb.playing) pb.advance(step);
    expect(cues(pb.events)).toEqual(frames.map((f) => [`cue-${f}`, f * 23_543_520, 0]));
    expect(framesToTicks(1, rate)).toBe(TICKS_PER_SECOND * 1001 / 30000);
  });

  it('reopens a pin at a half-frame tick exactly, displaying the frame it falls in without snapping it', () => {
    const score = threeRoomScore();
    const half = framesToTicks(250, score.frameRate) + framesToTicks(1, score.frameRate) / 2;
    const opened = reopenPin({ takeId: 'take-a', cueId: 'cue-b-hold', tick: half }, { id: 'take-a', score });
    expect(opened).toEqual({ ok: true, takeId: 'take-a', tick: half, cueId: 'cue-b-hold', notice: null });
    expect(formatTimecode(half, score.frameRate)).toBe('00:00:10:00');
    expect(formatTimecode(half + framesToTicks(1, score.frameRate) / 2, score.frameRate)).toBe('00:00:10:01');
  });

  it('scrubbing during a manual hold releases it without firing; scrubbing back re-holds; scrubbing past leaves it for Go', () => {
    const pb = new Playback(threeRoomScore()); pb.apply({ kind: 'play' });
    pb.advance(seconds(25));
    expect(pb.held).toBe('cue-b-hold');
    pb.apply({ kind: 'seek', to: seconds(19) });
    expect([pb.held, pb.fires.some((f) => f.cueId === 'cue-b-hold')]).toEqual([null, false]);
    pb.advance(seconds(5));
    expect([pb.held, pb.tick]).toEqual(['cue-b-hold', seconds(20)]);
    pb.apply({ kind: 'seek', to: seconds(25) });
    pb.advance(seconds(1));
    expect(pb.tick).toBe(seconds(26)); // no hold behind the playhead
    pb.apply({ kind: 'go' });
    expect(cues(pb.events).filter(([id]) => id === 'cue-b-hold')).toEqual([['cue-b-hold', seconds(26), 0]]);
  });

  it('an input logged as the loop wraps lands at the loop start of the next pass, and replays there at any display rate', async () => {
    const score = threeRoomScore();
    const manifest = await manifestFromSnapshot('take-a', scoredSnapshot(), { 'media/room-c-loop.mp4': 'sha256:fixture-loop' });
    const pb = new Playback(score); const rec = new Recorder(pb);
    rec.input({ kind: 'play' });
    pb.advance(seconds(20)); rec.input({ kind: 'go' });
    pb.advance(seconds(30)); // exactly to the loop end (50 s): wraps to 40 s, pass 1
    expect([pb.tick, pb.pass]).toEqual([seconds(40), 1]);
    rec.input({ kind: 'presence', zoneIds: ['room-a'] });
    pb.advance(seconds(1));
    const record = await makeRecord(score, manifest, 'seed-1', rec.log);
    expect(record.inputs.at(-1)).toMatchObject({ pass: 1, tick: seconds(40) });
    // A time cue at exactly the loop end never fires inside the loop (half-open [start, end)).
    expect(cues(pb.events).some(([, t]) => t === seconds(50))).toBe(false);
    const live = cues(pb.events);
    for (const hz of [30, 90]) {
      const r = await replay(record, score, manifest, { displayHz: hz, wallSeconds: 51 + 1 / hz });
      expect(r.cueOrder.map((c) => [c.cueId, c.tick, c.pass])).toEqual(live);
    }
  });

  it('two zone transitions at the same tick fire in input order; two zones entered at once fire in cue order', () => {
    const score = threeRoomScore();
    const past = () => { const p = new Playback(score); p.apply({ kind: 'play' }); p.advance(seconds(20)); p.apply({ kind: 'go' }); p.advance(seconds(21)); return p; };
    const pb = past();
    expect(pb.tick).toBe(seconds(41));
    pb.apply({ kind: 'presence', zoneIds: ['room-c'] });
    pb.apply({ kind: 'presence', zoneIds: ['room-a'] });
    expect(cues(pb.events).slice(-2)).toEqual([['cue-c-enter', seconds(41), 0], ['cue-a-again', seconds(41), 0]]);
    const both = past();
    both.apply({ kind: 'presence', zoneIds: ['room-a', 'room-c'] });
    expect(cues(both.events).slice(-2).map(([id]) => id)).toEqual(['cue-a-again', 'cue-c-enter']);
  });

  it('a backgrounded tab that resumes with one large step matches steady frames and replay', async () => {
    const score = threeRoomScore();
    const steady = new Playback(score); steady.apply({ kind: 'play' });
    for (let i = 0; i < 60 * 15; i++) steady.advance(msToTicks(1000 / 60));
    const resumed = new Playback(score); resumed.apply({ kind: 'play' });
    for (let i = 0; i < 60 * 2; i++) resumed.advance(msToTicks(1000 / 60));
    resumed.advance(msToTicks(13_000)); // 13 s without display frames, then one catch-up step
    expect(cues(resumed.events)).toEqual(cues(steady.events));
    expect(resumed.sample(seconds(12))).toEqual(steady.sample(seconds(12)));
  });

  it('a date change or show-start change moves venue labels, never cue ticks, and stays exact past 3.5 hours', () => {
    const score = threeRoomScore();
    const before = JSON.stringify(score.cues);
    const late = { startUtcMs: Date.UTC(2026, 11, 31, 23, 59, 50), timeZone: 'UTC' };
    expect(venueClock(late, seconds(5))).toBe('23:59:55 UTC');
    expect(venueClock(late, seconds(15))).toBe('00:00:05 UTC');
    expect(JSON.stringify(score.cues)).toBe(before);
    // One tick before each millisecond boundary, deep into a long show: tick * 1000 exceeds 2^53 here.
    const perMs = TICKS_PER_SECOND / 1000;
    for (const ms of [5 * 3600_000, 24 * 3600_000, 72 * 3600_000 + 7]) {
      expect(venueInstant({ startUtcMs: 0, timeZone: 'UTC' }, ms * perMs - 1)).toBe(ms - 1);
      expect(venueInstant({ startUtcMs: 0, timeZone: 'UTC' }, ms * perMs)).toBe(ms);
    }
  });

  it('reconstructs three overlapping envelopes on one track identically after a seek', () => {
    const rate = { num: 25, den: 1 };
    const score: Score = {
      version: 1, frameRate: rate, durationTicks: seconds(20), loop: null,
      tracks: [{ id: 'trk', target: { kind: 'light', id: 'light-a' }, param: 'intensity', base: 0 }],
      cues: [
        { id: 'up', order: 0, trigger: { type: 'time', at: seconds(1) }, changes: [{ trackId: 'trk', curve: 'linear', points: [{ at: seconds(4), value: 1 }] }] },
        { id: 'dip', order: 0, trigger: { type: 'time', at: seconds(3) }, changes: [{ trackId: 'trk', curve: 'linear', points: [{ at: seconds(1), value: 0.2 }, { at: seconds(3), value: 0.6 }] }] },
        { id: 'flash', order: 0, trigger: { type: 'time', at: seconds(4) }, changes: [{ trackId: 'trk', curve: 'step', points: [{ at: 0, value: 0.9 }, { at: framesToTicks(12, rate), value: 0.4 }] }] },
      ],
    };
    const checks = [seconds(2), seconds(3) + framesToTicks(10, rate), seconds(4), seconds(4) + framesToTicks(11, rate), seconds(4) + framesToTicks(12, rate), seconds(9)];
    const continuous = new Playback(score); continuous.apply({ kind: 'play' }); continuous.advance(seconds(10));
    for (const at of checks) {
      const seeked = new Playback(score); seeked.apply({ kind: 'seek', to: at + 1 });
      expect(seeked.sample(at)).toEqual(continuous.sample(at));
    }
    // Independent values: 'dip' starts from up's 0.5 at 3 s; 'flash' steps 0.9 then 0.4 after 12 frames.
    expect(continuous.sample(seconds(3) + framesToTicks(10, rate))[0].value).toBeCloseTo(0.5 + (0.2 - 0.5) * 0.4, 12);
    expect(continuous.sample(seconds(4) + framesToTicks(11, rate))[0].value).toBe(0.9);
    expect(continuous.sample(seconds(4) + framesToTicks(12, rate))[0].value).toBe(0.4);
  });

  it('refuses to replay a take where a target was removed, even when a look-alike replacement exists', async () => {
    const score = threeRoomScore();
    const scene = scoredSnapshot();
    const removed = { ...scene, objects: scene.objects.map((o) => (o.id === 'light-b' ? { ...o, id: 'light-b-2', name: 'Wash B' } : o)) };
    const manifest = await manifestFromSnapshot('take-a', removed, { 'media/room-c-loop.mp4': 'sha256:fixture-loop' });
    const record = await makeRecord(score, manifest, 'seed-1', [{ seq: 1, pass: 0, tick: 0, input: { kind: 'play' } }]);
    await expect(replay(record, score, manifest, { displayHz: 30, wallSeconds: 1 })).rejects.toMatchObject({ problems: ['Dangling light light-b on track trk-light-b'] });
  });

  it('matches an independently written expected event table for the three-room script', () => {
    const pb = new Playback(threeRoomScore()); pb.apply({ kind: 'play' });
    pb.advance(seconds(22)); pb.apply({ kind: 'go' });
    pb.advance(seconds(10)); pb.apply({ kind: 'presence', zoneIds: ['room-c'] });
    pb.advance(seconds(13)); pb.apply({ kind: 'presence', zoneIds: ['room-a'] });
    // Pass 0: cue-a-again steps light A to 0.3 at 43 s (and back to 0 two seconds later).
    const lightA = (t: number) => sampleTracks(pb.score, pb.fires, t).find((v) => v.trackId === 'trk-light-a')!.value;
    expect([lightA(seconds(44)), lightA(seconds(45))]).toEqual([0.3, 0]);
    pb.advance(seconds(10));
    // Written by hand from the fixture, not produced by the engine (frames at 25 fps):
    // advance(22 s) stops at the 20 s hold, so Go lands at frame 500 and the later inputs at 30 s (750) and 43 s (1075).
    // At 30 s the presence input applies before cue-a-out, whose 30 s time is not yet inside a [from, to) window.
    const expected = [
      ['cue-open', 0, 0], ['cue-tie-0', 250, 0], ['cue-tie-1', 250, 0], ['cue-tie-2', 250, 0], ['cue-b-hold', 500, 0],
      ['cue-c-enter', 750, 0], ['cue-a-out', 750, 0], ['cue-pulse', 1050, 0], ['cue-a-again', 1075, 0], ['cue-pulse', 1050, 1],
    ].map(([id, frame, pass]) => [id, (frame as number) * (TICKS_PER_SECOND / 25), pass]);
    expect(cues(pb.events)).toEqual(expected);
    // Pass 1 rearmed the loop: only its own pulse remains inside [40 s, 50 s).
    expect(pb.fires.filter((f) => f.tick >= seconds(40)).map((f) => [f.cueId, f.pass])).toEqual([['cue-pulse', 1]]);
  });
});
