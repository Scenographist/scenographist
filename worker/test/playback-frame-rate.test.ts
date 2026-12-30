// Changing a score's frame rate (#380). Expected times are worked out here from frames and seconds.
import { describe, expect, it } from "vitest";
import { cueTick, formatTimecode } from "../../shared/playback/authoring";
import { Playback } from "../../shared/playback/engine";
import { changeFrameRate, FRAME_RATES, rateLabel } from "../../shared/playback/frame-rate";
import type { Score } from "../../shared/playback/score";
import { exactRate, MAX_TICK, rescaleTick, TICKS_PER_SECOND as S } from "../../shared/playback/ticks";

const NTSC = { num: 30000, den: 1001 };
const at25 = (frame: number) => (frame * S) / 25;
const score = (): Score => ({
  version: 1, frameRate: { num: 25, den: 1 }, durationTicks: 60 * S, loop: { start: at25(50), end: at25(100) },
  tracks: [{ id: "t", target: { kind: "light", id: "key" }, param: "intensity", base: 0 }],
  cues: [
    { id: "a", label: "House out", order: 0, trigger: { type: "time", at: at25(12) }, changes: [{ trackId: "t", curve: "linear", points: [{ at: at25(25), value: 1 }] }] },
    { id: "b", order: 0, trigger: { type: "manual", at: at25(50) }, changes: [] },
    { id: "c", order: 0, trigger: { type: "zone-entry", zoneId: "z", after: at25(75), rearm: "once" }, changes: [] },
  ],
});
const changed = (...args: Parameters<typeof changeFrameRate>) => { const c = changeFrameRate(...args); if (!c.result.ok) throw new Error(c.result.error); return { ...c, score: c.result.score }; };
const times = (s: Score) => [s.durationTicks, s.loop!.start, s.loop!.end, ...s.cues.map(cueTick), ...s.cues.flatMap((c) => c.changes.flatMap((x) => x.points.map((p) => p.at)))];

describe("changing the frame rate of a score (#380)", () => {
  it("keeps every time, and names those that now start between two frames", () => {
    const before = score(), { score: after, between, rounded } = changed(before, { num: 24, den: 1 }, "times");
    expect(times(after)).toEqual(times(before));
    expect(after.frameRate).toEqual({ num: 24, den: 1 });
    // 12 frames at 25 is 0.48 s, which is 11.52 frames at 24. 1, 2, 3, 4 and 60 seconds are whole frames at both.
    expect(between).toEqual([{ what: "House out", frame: 11 }]);
    expect(rounded).toBe(0);
    expect(before).toEqual(score());
  });

  it("keeps every frame number, so that everything runs at the new speed", () => {
    const { score: after, between } = changed(score(), { num: 30, den: 1 }, "frames");
    // Frames 1500, 50, 100, 12, 50, 75 and 25, at 30 a second.
    expect(times(after)).toEqual([1500, 50, 100, 12, 50, 75, 25].map((frame) => (frame * S) / 30));
    expect(after.durationTicks).toBe(50 * S);
    expect(between).toEqual([]);
    expect(after.cues.map((c) => formatTimecode(cueTick(c), after.frameRate))).toEqual(["00:00:00:12", "00:00:01:20", "00:00:02:15"]);
    expect(times(changed(after, { num: 25, den: 1 }, "frames").score)).toEqual(times(score()));
  });

  it("lands on exact ticks at every rate offered, and comes back to the same score", () => {
    for (const { rate, label } of FRAME_RATES) {
      expect(exactRate(rate), label).toBe(true);
      const { score: there, rounded, between } = changed(score(), rate, "frames");
      expect([label, rounded, between]).toEqual([label, 0, []]);
      expect(changed(there, score().frameRate, "frames").score).toEqual(score());
      expect(rateLabel(rate)).toBe(label);
    }
    // Five frames at 30000/1001 are 5005/30000 s.
    expect(rescaleTick(at25(5), { num: 25, den: 1 }, NTSC)).toEqual({ tick: (5005 * S) / 30000, exact: true });
    expect(rateLabel({ num: 48, den: 2 })).toBe("24");
    expect(rateLabel({ num: 12, den: 1 })).toBe("12/1");
  });

  it("says when a time was rounded, and keeps the part of a frame a cue starts in", () => {
    const loose = score();
    loose.cues[0].trigger = { type: "time", at: at25(12) + 1 };
    const { score: after, rounded, between } = changed(loose, { num: 60, den: 1 }, "frames");
    // One tick is 25/60 of a tick at the new rate, so it rounds to none and the cue lands on frame 12.
    expect([cueTick(after.cues[0]), rounded, between]).toEqual([(12 * S) / 60, 1, []]);
    loose.cues[0].trigger = { type: "time", at: at25(12.5) };
    expect(changed(loose, { num: 50, den: 1 }, "frames")).toMatchObject({ rounded: 0, between: [{ what: "House out", frame: 12 }] });
  });

  it("fires the same cues in the same order at either speed", () => {
    const fired = (s: Score) => { const p = new Playback({ ...s, loop: null }); p.apply({ kind: "play" }); p.advance(5 * S); p.apply({ kind: "go" }); return p.events.filter((e) => e.type === "cue").map((e) => (e as { cueId: string }).cueId); };
    const expected = fired(score());
    expect(expected).toEqual(["a", "b"]);
    for (const { rate } of FRAME_RATES) for (const keep of ["times", "frames"] as const) expect(fired(changed(score(), rate, keep).score)).toEqual(expected);
  });

  it("refuses a rate or a length that cannot be played, and changes nothing", () => {
    const source = score();
    for (const rate of [{ num: 0, den: 1 }, { num: 25.5, den: 1 }, { num: 2000, den: 1 }]) expect(changeFrameRate(source, rate, "times").result).toMatchObject({ ok: false, score: source });
    expect(changeFrameRate({ ...source, durationTicks: MAX_TICK }, { num: 24, den: 1 }, "frames").result).toMatchObject({ ok: false, error: "The score would be longer than can be played" });
    expect(source).toEqual(score());
  });
});
