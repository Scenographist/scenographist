import { describe, expect, it } from 'vitest';
import { Playback, Recorder, type Input } from '../../shared/playback/engine';
import { makeRecord, replay, ReplayMismatch, type ReplayRecord } from '../../shared/playback/replay';
import { canonicalJson, manifestFromSnapshot, type PlaybackManifest } from '../../shared/playback/targets';
import { msToTicks, seconds } from '../../shared/playback/ticks';
import { deepFreeze, scoredSnapshot, threeRoomScore } from '../../tests/fixtures/playback/three-room';
import { scoreOf, type Score } from '../../shared/playback/score';

// Wall-clock script of a 75 s rehearsal of the 60 s fixture: a manual hold
// released after 3 s, a visitor entering room C, a 5 s pause, and three
// entries into room A while the 40–50 s section loops.
const script: [number, Input][] = [
  [0, { kind: 'play' }], [0, { kind: 'presence', zoneIds: ['room-a'] }],
  [12_000, { kind: 'presence', zoneIds: ['room-b'] }],
  [23_000, { kind: 'go' }],
  [27_000, { kind: 'presence', zoneIds: ['room-c'] }],
  [35_000, { kind: 'pause' }], [40_000, { kind: 'play' }],
  [47_000, { kind: 'presence', zoneIds: [] }], [49_000, { kind: 'presence', zoneIds: ['room-a'] }],
  [58_000, { kind: 'presence', zoneIds: [] }], [61_000, { kind: 'presence', zoneIds: ['room-a'] }],
  [64_000, { kind: 'go' }],
];
const sampleTicks = Array.from({ length: 60 }, (_, i) => seconds(i));

/** The live run: a 60 Hz display loop applying the scripted inputs as they come due. */
function live(score: Score) {
  const pb = new Playback(score, sampleTicks);
  let wall = 0;
  const rec = new Recorder(pb, () => wall);
  const queue = [...script];
  for (let f = 1; f <= 75 * 60; f++) {
    wall = (f * 1000) / 60;
    while (queue.length && queue[0][0] <= wall) rec.input(queue.shift()![1]);
    if (pb.playing) pb.advance(msToTicks(1000 / 60));
  }
  return { pb, log: rec.log };
}

let setup: Promise<{ score: Score; manifest: PlaybackManifest; record: ReplayRecord; live: ReturnType<typeof live>; snapshotJson: string }> | null = null;
function fixture() {
  return (setup ??= (async () => {
    const snapshot = deepFreeze(scoredSnapshot());
    const snapshotJson = canonicalJson(snapshot);
    const read = scoreOf(snapshot);
    if (read.status !== 'ok') throw new Error(read.status);
    const manifest = await manifestFromSnapshot('take-three-room-a', snapshot, { 'media/room-c-loop.mp4': 'sha256:fixture-loop' });
    const run = live(read.score);
    const record = await makeRecord(read.score, manifest, 'seed-0001', run.log);
    return { score: read.score, manifest, record, live: run, snapshotJson };
  })());
}

describe('#380 replay proof (synthetic fixture, not acceptance)', () => {
  it('records ordered inputs with their project positions, and pins take, asset digests and seed', async () => {
    const { record, manifest } = await fixture();
    expect(record).toMatchObject({ format: 'scenographist.replay/1', takeId: 'take-three-room-a', takeDigest: manifest.digest, seed: 'seed-0001', assetDigests: { 'media/room-c-loop.mp4': 'sha256:fixture-loop' } });
    expect(record.takeDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(record.inputs.map((i) => i.seq)).toEqual(record.inputs.map((_, i) => i + 1));
    const go = record.inputs.filter((i) => i.input.kind === 'go');
    expect(go[0]).toMatchObject({ pass: 0, tick: seconds(20), wallMs: 23_000 });
    expect(go[1].input).toEqual({ kind: 'go' });
  });

  it('replays at 30 and 90 display updates per second with the same cue order, targets and sampled state', async () => {
    const { score, manifest, record, live: run } = await fixture();
    const a = await replay(record, score, manifest, { displayHz: 30, wallSeconds: 75, sampleTicks });
    const b = await replay(record, score, manifest, { displayHz: 90, wallSeconds: 75, sampleTicks });
    const liveOrder = run.pb.events.flatMap((e) => (e.type === 'cue' ? [{ cueId: e.cueId, tick: e.tick, pass: e.pass }] : []));
    expect(a.cueOrder).toEqual(liveOrder);
    expect(b.cueOrder).toEqual(liveOrder);
    expect(a.resolution).toEqual(b.resolution);
    expect(a.resolution.ok).toBe(true);
    expect(a.samples.size).toBeGreaterThan(50);
    const common = [...a.samples.keys()].filter((k) => b.samples.has(k) && run.pb.samples.has(k));
    expect(common.length).toBe(a.samples.size);
    for (const k of common) { expect(b.samples.get(k), k).toEqual(a.samples.get(k)); expect(run.pb.samples.get(k), k).toEqual(a.samples.get(k)); }
    expect(liveOrder.map((c) => c.cueId)).toEqual(expect.arrayContaining(['cue-open', 'cue-tie-0', 'cue-b-hold', 'cue-c-enter', 'cue-a-out', 'cue-pulse', 'cue-a-again']));
    // The 3 s hold and the 5 s pause stop project time: 75 s of wall time is 67 s of play.
    // Where the run stops depends on wall pacing (within one display update); state is compared at common ticks.
    for (const t of [b.finalTick, run.pb.tick]) expect(Math.abs(a.finalTick - t)).toBeLessThanOrEqual(msToTicks(1000 / 30));
  });

  it('does not advance a tick during five wall seconds of pause', async () => {
    const { score, manifest, record } = await fixture();
    for (const hz of [30, 90]) {
      const r = await replay(record, score, manifest, { displayHz: hz, wallSeconds: 75, sampleTicks });
      const paused = r.ticksByFrame.slice(Math.ceil(35.1 * hz), Math.floor(39.9 * hz));
      expect(paused.length).toBeGreaterThan(100);
      expect(new Set(paused).size, `${hz} Hz`).toBe(1);
    }
  });

  it('loops the event-triggered section: per pass, the time cue fires once and the zone cue once per recorded entry', async () => {
    const { score, manifest, record } = await fixture();
    const counts = async (hz: number) => {
      const r = await replay(record, score, manifest, { displayHz: hz, wallSeconds: 75, sampleTicks });
      const passes = r.events.filter((e) => e.type === 'loop').length;
      return Array.from({ length: passes }, (_, pass) => ({ pass,
        pulse: r.cueOrder.filter((c) => c.pass === pass && c.cueId === 'cue-pulse').length,
        again: r.cueOrder.filter((c) => c.pass === pass && c.cueId === 'cue-a-again').length }));
    };
    const entries = (pass: number) => record.inputs.filter((i) => i.pass === pass && i.tick >= seconds(40) && i.input.kind === 'presence' && i.input.zoneIds.includes('room-a')).length;
    const at30 = await counts(30);
    expect(at30.length).toBeGreaterThanOrEqual(2);
    expect(at30).toEqual(at30.map(({ pass }) => ({ pass, pulse: 1, again: entries(pass) })));
    expect(at30.map((c) => c.again)).toEqual([1, 1]);
    expect(await counts(90)).toEqual(at30);
  });

  it('refuses a record whose take, asset, score or seed differ', async () => {
    const { score, manifest, record } = await fixture();
    const cases: [Partial<ReplayRecord>, string][] = [
      [{ takeId: 'take-b' }, 'Take take-b is not take-three-room-a'],
      [{ takeDigest: 'sha256:00' }, 'Take digest differs'],
      [{ assetDigests: { 'media/room-c-loop.mp4': 'sha256:other' } }, 'Asset digest differs: media/room-c-loop.mp4'],
      [{ seed: '' }, 'Seed missing'],
    ];
    for (const [change, problem] of cases)
      await expect(replay({ ...record, ...change }, score, manifest, { displayHz: 30, wallSeconds: 1 })).rejects.toMatchObject({ problems: [problem] });
    const edited = threeRoomScore(); edited.cues[0].order = 9;
    await expect(replay(record, edited, manifest, { displayHz: 30, wallSeconds: 1 })).rejects.toBeInstanceOf(ReplayMismatch);
    const other = await manifestFromSnapshot('take-three-room-a', { ...scoredSnapshot(), revision: 8 }, { 'media/room-c-loop.mp4': 'sha256:fixture-loop' });
    await expect(replay(record, score, other, { displayHz: 30, wallSeconds: 1 })).rejects.toMatchObject({ problems: ['Take digest differs'] });
  });

  it('leaves the frozen take and its digest unchanged after replays', async () => {
    const { score, manifest, record, snapshotJson } = await fixture();
    await replay(record, score, manifest, { displayHz: 30, wallSeconds: 75, sampleTicks });
    const snapshot = scoredSnapshot();
    expect(canonicalJson(snapshot)).toBe(snapshotJson);
    expect((await manifestFromSnapshot('take-three-room-a', snapshot, { 'media/room-c-loop.mp4': 'sha256:fixture-loop' })).digest).toBe(manifest.digest);
  });
});
