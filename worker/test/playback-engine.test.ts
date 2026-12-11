import { describe, expect, it } from 'vitest';
import { Playback, Recorder, type PlaybackEvent } from '../../shared/playback/engine';
import { seconds } from '../../shared/playback/ticks';
import { threeRoomScore } from '../../tests/fixtures/playback/three-room';

const cues = (events: PlaybackEvent[]) => events.flatMap((e) => (e.type === 'cue' ? [`${e.cueId}@${e.tick / seconds(1)}`] : []));
const light = (pb: Playback, track: string, t = pb.tick) => pb.sample(t).find((v) => v.trackId === track)!.value;
const playing = () => { const pb = new Playback(threeRoomScore()); pb.apply({ kind: 'play' }); return pb; };

describe('#380 trigger semantics', () => {
  it('holds at a manual cue and Go fires the next eligible cue', () => {
    const pb = playing();
    expect(pb.advance(seconds(25))).toBe(seconds(20));
    expect(pb).toMatchObject({ tick: seconds(20), held: 'cue-b-hold' });
    expect(pb.advance(seconds(5))).toBe(0);
    pb.apply({ kind: 'go' });
    expect(pb.held).toBeNull();
    expect(cues(pb.events).at(-1)).toBe('cue-b-hold@20');
    pb.advance(seconds(1.92));
    expect(light(pb, 'trk-light-b')).toBeCloseTo(0.8, 12);
  });

  it('ignores a Go with nothing waiting instead of queuing it for a later hold', () => {
    const pb = playing();
    pb.advance(seconds(5));
    pb.apply({ kind: 'go' }); pb.apply({ kind: 'go' });
    expect(pb.events.filter((e) => e.type === 'ignored')).toHaveLength(2);
    pb.advance(seconds(20));
    expect(pb.held).toBe('cue-b-hold');
    expect(cues(pb.events)).not.toContain('cue-b-hold@20');
    // After a seek past an unreleased hold, Go fires that cue at the current tick.
    pb.apply({ kind: 'seek', to: seconds(25) });
    pb.apply({ kind: 'go' });
    expect(cues(pb.events).at(-1)).toBe('cue-b-hold@25');
  });

  it('fires zone entry only on an outside-to-inside change, in order at equal timestamps', () => {
    const score = threeRoomScore();
    score.cues.push({ id: 'cue-c-also', order: 0, trigger: { type: 'zone-entry', zoneId: 'room-c', after: 0, rearm: 'once' }, changes: [] },
      { id: 'cue-c-first', order: 0, trigger: { type: 'zone-entry', zoneId: 'room-c', after: 0, rearm: 'once' }, changes: [] });
    const pb = new Playback(score), rec = new Recorder(pb);
    rec.input({ kind: 'presence', zoneIds: ['room-c'] });
    rec.input({ kind: 'presence', zoneIds: ['room-c'] });
    rec.input({ kind: 'presence', zoneIds: ['room-b', 'room-c'] });
    expect(cues(pb.events)).toEqual(['cue-c-also@0', 'cue-c-enter@0', 'cue-c-first@0']);
    expect(rec.log.map((l) => [l.seq, l.tick])).toEqual([[1, 0], [2, 0], [3, 0]]);
  });

  it('enters and leaves a zone on consecutive ticks: once fires once, every-entry on each entry', () => {
    const pb = playing();
    pb.advance(seconds(20)); pb.apply({ kind: 'go' }); pb.advance(seconds(21));
    expect(pb.tick).toBe(seconds(41));
    for (const zones of [['room-a'], [], ['room-a'], ['room-c'], [], ['room-c']]) { pb.apply({ kind: 'presence', zoneIds: zones }); pb.advance(1); }
    expect(cues(pb.events).filter((c) => c.startsWith('cue-a-again') || c.startsWith('cue-c-enter'))).toEqual(['cue-a-again@41', `cue-a-again@${(seconds(41) + 2) / seconds(1)}`, `cue-c-enter@${(seconds(41) + 3) / seconds(1)}`]);
  });

  it('never repeats an event across pause and resume, in any number of steps', () => {
    const one = playing(); one.advance(seconds(15));
    const many = playing();
    for (let i = 0; i < 300; i++) { many.advance(seconds(0.05)); many.apply({ kind: 'pause' }); many.advance(seconds(1)); many.apply({ kind: 'play' }); }
    expect(many.tick).toBe(one.tick);
    expect(many.events).toEqual(one.events);
  });

  it('seeks across a cue threshold without dispatching it, and rebuilds sampled state on a backward seek', () => {
    const forward = playing(); forward.advance(seconds(20)); forward.apply({ kind: 'go' }); forward.advance(seconds(14));
    const at = forward.sample(seconds(33));
    const seeker = playing();
    seeker.apply({ kind: 'seek', to: seconds(31) });
    expect(cues(seeker.events)).toEqual([]);
    expect(seeker.fires.map((f) => `${f.cueId}${f.chased ? ' chased' : ''}`)).toEqual(['cue-open chased', 'cue-tie-0 chased', 'cue-tie-1 chased', 'cue-tie-2 chased', 'cue-a-out chased']);
    expect(light(seeker, 'trk-light-a', seconds(31))).toBeCloseTo(2 / 3, 12);
    // Backward: fires at or after the target are forgotten, then refire when reached.
    forward.apply({ kind: 'seek', to: seconds(30) });
    expect(forward.fires.some((f) => f.cueId === 'cue-a-out')).toBe(false);
    forward.advance(seconds(3));
    expect(forward.sample(seconds(33))).toEqual(at);
    expect(cues(forward.events).filter((c) => c.startsWith('cue-a-out'))).toEqual(['cue-a-out@30', 'cue-a-out@30']);
  });

  it('rearms every cue inside the loop on each pass and keeps per-pass counts equal', () => {
    const pb = playing(); pb.advance(seconds(20)); pb.apply({ kind: 'go' });
    pb.advance(seconds(20) + 1);
    const perPass: Record<number, string[]> = {};
    for (let pass = 0; pass < 3; pass++) {
      pb.apply({ kind: 'presence', zoneIds: ['room-a'] }); pb.advance(seconds(1)); pb.apply({ kind: 'presence', zoneIds: [] });
      pb.advance(seconds(9));
    }
    for (const e of pb.events) if (e.type === 'cue' && e.tick >= seconds(40)) (perPass[e.pass] ??= []).push(e.cueId);
    expect(Object.values(perPass)).toEqual([['cue-a-again', 'cue-pulse'], ['cue-a-again', 'cue-pulse'], ['cue-a-again', 'cue-pulse']]);
    expect(pb.events.filter((e) => e.type === 'loop').map((e) => e.pass)).toEqual([1, 2, 3]);
    expect(pb.tick).toBeLessThan(seconds(50));
  });
});
