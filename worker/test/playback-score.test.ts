import { describe, expect, it } from 'vitest';
import { readScore, scoreOf, scoreSchema, emptyScore, PLAYBACK_SETTINGS_KEY, type Score } from '../../shared/playback/score';
import { manifestFromSnapshot, resolveTargets, canonicalJson } from '../../shared/playback/targets';
import { Playback, sampleTracks, gainAt, type Fire } from '../../shared/playback/engine';
import { exactRate, framesToTicks, frameRateProblem, msToTicks, seconds, snapToFrame, ticksToFrames, TICKS_PER_SECOND } from '../../shared/playback/ticks';
import { venueClock, venueInstant } from '../../shared/playback/venue';
import { deepFreeze, scoredSnapshot, threeRoomScene, threeRoomScore } from '../../tests/fixtures/playback/three-room';
import { EXPERIENCE_KEY } from '../../shared/lens/experience/saved';

describe('#380 versioned playback data', () => {
  it('reads a frozen take through a read-only double and resolves every target by stable ID', async () => {
    const snapshot = deepFreeze(scoredSnapshot());
    const before = canonicalJson(snapshot);
    const manifest = await manifestFromSnapshot('take-a', snapshot);
    expect(manifest.source).toBe('double');
    expect(Object.isFrozen(manifest)).toBe(true);
    const read = scoreOf(snapshot);
    expect(read.status).toBe('ok');
    const res = resolveTargets((read as { score: Score }).score, manifest);
    expect(res).toMatchObject({ ok: true, dangling: [] });
    expect(res.resolved.map((r) => `${r.target.kind}:${r.target.id}`)).toEqual(['light:light-a', 'light:light-b', 'light:light-c', 'media:media/room-c-loop.mp4']);
    expect([...manifest.targets.zone]).toEqual(['room-a', 'room-b', 'room-c']);
    expect([...manifest.targets.stop]).toEqual(['stop-a', 'stop-b', 'stop-c']);
    expect([...manifest.targets.camera]).toEqual(['cam-1']);
    expect(canonicalJson(snapshot)).toBe(before);
  });

  it('resolves stop, light, camera and media targets independently of their labels', async () => {
    const scene = threeRoomScene();
    const renamed = structuredClone(scene);
    for (const o of renamed.objects) o.name = `Renamed ${o.name}`;
    const plan = renamed.settings[EXPERIENCE_KEY] as { zones: { name: string }[]; routes: { name: string }[] };
    plan.zones.forEach((z) => (z.name = `Other ${z.name}`)); plan.routes[0].name = 'Other route';
    const score = threeRoomScore();
    score.tracks.push({ id: 'trk-cam', target: { kind: 'camera', id: 'cam-1' }, param: 'level', base: 0 }, { id: 'trk-stop', target: { kind: 'stop', id: 'stop-b' }, param: 'level', base: 0 });
    const a = resolveTargets(score, await manifestFromSnapshot('t', scene)), b = resolveTargets(score, await manifestFromSnapshot('t', renamed));
    expect(b).toEqual(a);
    expect(b.ok).toBe(true);
  });

  it('reports dangling targets and zone triggers before playback', async () => {
    const scene = threeRoomScene();
    scene.objects = scene.objects.filter((o) => o.id !== 'light-b' && o.id !== 'screen-c');
    const score = threeRoomScore();
    score.cues.push({ id: 'cue-ghost', order: 0, trigger: { type: 'zone-entry', zoneId: 'room-z', after: 0, rearm: 'once' }, changes: [] });
    const res = resolveTargets(score, await manifestFromSnapshot('t', scene));
    expect(res.ok).toBe(false);
    expect(res.dangling).toEqual([
      { owner: 'track', ownerId: 'trk-light-b', target: { kind: 'light', id: 'light-b' } },
      { owner: 'track', ownerId: 'trk-gain-c', target: { kind: 'media', id: 'media/room-c-loop.mp4' } },
      { owner: 'cue', ownerId: 'cue-ghost', target: { kind: 'zone', id: 'room-z' } },
    ]);
  });

  it('requires stable unique IDs and known tracks', () => {
    const dup = threeRoomScore(); dup.cues[1].id = 'cue-open';
    expect(scoreSchema.safeParse(dup).success).toBe(false);
    const bad = threeRoomScore(); bad.tracks[0].id = 'Wash A (front)';
    expect(scoreSchema.safeParse(bad).success).toBe(false);
    const unknown = threeRoomScore(); unknown.cues[0].changes[0].trackId = 'trk-missing';
    expect(readScore(unknown)).toMatchObject({ status: 'invalid', issues: ['cues.0.changes.0.trackId: Unknown track: trk-missing'] });
    expect(readScore(threeRoomScore()).status).toBe('ok');
  });

  it('gives a take without a score a virtual empty timeline that plays to the end', () => {
    const read = scoreOf(threeRoomScene());
    expect(read).toEqual({ status: 'legacy', score: emptyScore() });
    const pb = new Playback(read.status === 'legacy' ? read.score : emptyScore());
    pb.apply({ kind: 'play' }); pb.advance(seconds(61));
    expect(pb.events).toEqual([{ type: 'end', tick: seconds(60), pass: 0 }]);
    expect(pb.sample()).toEqual([]);
  });

  it('refuses an unknown version without rewriting the stored take', () => {
    const snapshot = deepFreeze({ ...threeRoomScene(), settings: { [PLAYBACK_SETTINGS_KEY]: { ...threeRoomScore(), version: 2 } } });
    const before = canonicalJson(snapshot);
    expect(scoreOf(snapshot)).toEqual({ status: 'unsupported', version: 2 });
    expect(readScore({ tracks: [] })).toEqual({ status: 'unsupported', version: undefined });
    expect(canonicalJson(snapshot)).toBe(before);
  });
});

describe('#380 time and interpolation', () => {
  it('keeps project time in integer ticks and validates positive rational frame rates', () => {
    expect(Number.isSafeInteger(framesToTicks(1, { num: 24000, den: 1001 }))).toBe(true);
    for (const r of [{ num: 0, den: 1 }, { num: -24, den: 1 }, { num: 23.976, den: 1 }, { num: 24, den: 0 }, { num: 24, den: 1.5 }, { num: 1_000_001, den: 1 }, { num: 2000, den: 1 }])
      expect(frameRateProblem(r), JSON.stringify(r)).not.toBeNull();
    expect(frameRateProblem({ num: 24000, den: 1001 })).toBeNull();
    const s = threeRoomScore(); s.cues[0].trigger = { type: 'time', at: 1.5 };
    expect(scoreSchema.safeParse(s).success).toBe(false);
    expect(scoreSchema.safeParse({ ...threeRoomScore(), frameRate: { num: 25, den: 0 } }).success).toBe(false);
  });

  it('converts frames to ticks with explicit rounding only where a rate is inexact', () => {
    for (const num of [24, 25, 30, 48, 50, 60, 90, 120]) expect(exactRate({ num, den: 1 })).toBe(true);
    for (const num of [24000, 30000, 60000]) expect(exactRate({ num, den: 1001 })).toBe(true);
    expect(exactRate({ num: 7, den: 1 })).toBe(true);
    const eleven = { num: 11, den: 1 };
    expect(exactRate(eleven)).toBe(false);
    expect([framesToTicks(1, eleven, 'floor'), framesToTicks(1, eleven, 'ceil'), framesToTicks(1, eleven, 'nearest')]).toEqual([64_145_454, 64_145_455, 64_145_455]);
    expect(framesToTicks(3, eleven, 'nearest')).toBe(192_436_364);
    expect(snapToFrame(seconds(1) + 5, { num: 25, den: 1 })).toBe(seconds(1));
  });

  it('converts 24000/1001 exactly over a 24-hour interval', () => {
    const ntsc = { num: 24000, den: 1001 };
    expect(framesToTicks(1, ntsc)).toBe(29_429_400);
    const day = 86_400 * TICKS_PER_SECOND;
    const frames = ticksToFrames(day, ntsc, 'floor');
    expect(frames).toBe(2_071_528);
    expect(framesToTicks(frames, ntsc)).toBe(frames * 29_429_400);
    expect(framesToTicks(frames, ntsc)).toBeLessThanOrEqual(day);
    expect(framesToTicks(frames + 1, ntsc)).toBeGreaterThan(day);
    expect(ticksToFrames(framesToTicks(frames, ntsc), ntsc)).toBe(frames);
  });

  it('keeps venue time outside playback: a daylight-saving change moves a label, never a cue', () => {
    // 29 March 2026, 00:30 GMT in London: clocks go forward at 01:00 GMT.
    const schedule = { startUtcMs: Date.UTC(2026, 2, 29, 0, 30), timeZone: 'Europe/London' };
    const hour = seconds(3600);
    expect(venueClock(schedule, 0)).toMatch(/^00:30:00 GMT/);
    expect(venueClock(schedule, hour)).toMatch(/^02:30:00 BST/);
    expect(venueInstant(schedule, hour) - venueInstant(schedule, 0)).toBe(3_600_000);
    const score = threeRoomScore();
    const run = () => { const pb = new Playback(score); pb.apply({ kind: 'play' }); pb.advance(seconds(15)); return pb.events; };
    const reference = run();
    for (const tz of ['Europe/London', 'America/New_York', 'Australia/Lord_Howe']) { void venueClock({ ...schedule, timeZone: tz }, hour); expect(run()).toEqual(reference); }
    expect(Object.keys(score)).not.toContain('timeZone');
  });

  it('orders simultaneous cues by order, then ID, whatever the stored order', () => {
    const score = threeRoomScore();
    const shuffled = { ...score, cues: [...score.cues].reverse() };
    for (const s of [score, shuffled]) {
      const pb = new Playback(s); pb.apply({ kind: 'play' }); pb.advance(seconds(11));
      expect(pb.events.filter((e) => e.type === 'cue').map((e) => (e as { cueId: string }).cueId)).toEqual(['cue-open', 'cue-tie-0', 'cue-tie-1', 'cue-tie-2']);
      expect(pb.sample(seconds(10)).find((v) => v.trackId === 'trk-light-b')!.value).toBe(0.2);
    }
  });

  it('samples envelopes at exact ticks, including boundaries, steps and zero-duration changes', () => {
    const score = threeRoomScore();
    const fires: Fire[] = [{ cueId: 'cue-open', tick: 0, seq: 1, pass: 0 }];
    const a = (t: number) => sampleTracks(score, fires, t).find((v) => v.trackId === 'trk-light-a')!.value;
    expect([a(0), a(seconds(0.5)), a(seconds(1)), a(seconds(2) - 1), a(seconds(2)), a(seconds(9))]).toEqual([0, 0.25, 0.5, 1 - 1 / seconds(2), 1, 1]);
    const pulse = [...fires, { cueId: 'cue-pulse', tick: seconds(42), seq: 2, pass: 0 }];
    const p = (t: number) => sampleTracks(score, pulse, t).find((v) => v.trackId === 'trk-light-a')!.value;
    expect([p(seconds(42) - 1), p(seconds(42)), p(seconds(42.5)), p(seconds(43))]).toEqual([1, 0.5, 0.25, 0]);
    const step = [{ cueId: 'cue-a-again', tick: seconds(44), seq: 1, pass: 0 }];
    const s = (t: number) => sampleTracks(score, step, t).find((v) => v.trackId === 'trk-light-a')!.value;
    expect([s(seconds(44) - 1), s(seconds(44)), s(seconds(46) - 1), s(seconds(46))]).toEqual([0, 0.3, 0.3, 0]);
    // A new change ramps from the value at its own fire tick.
    const over = [...fires, { cueId: 'cue-a-out', tick: seconds(1), seq: 2, pass: 0 }];
    const o = (t: number) => sampleTracks(score, over, t).find((v) => v.trackId === 'trk-light-a')!.value;
    expect([o(seconds(1)), o(seconds(2.5)), o(seconds(4))]).toEqual([0.5, 0.25, 0]);
  });

  it('exposes gain values to S10 as data, by track and target', () => {
    const fires: Fire[] = [{ cueId: 'cue-c-enter', tick: seconds(30), seq: 1, pass: 0 }];
    expect(gainAt(threeRoomScore(), fires, seconds(30.5))).toEqual([{ trackId: 'trk-gain-c', target: { kind: 'media', id: 'media/room-c-loop.mp4' }, param: 'gain', value: 0.3 }]);
    expect(msToTicks(1000 / 90)).toBe(7_840_000);
  });
});
