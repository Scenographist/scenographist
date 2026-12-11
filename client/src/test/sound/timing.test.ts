/** #387 synchronisation (41–50) against a local stand-in for S09's tick interface. */
import { describe, expect, it } from "vitest";
import { sampleEnvelope } from "@shared/sound/mix";
import {
  CueTransport,
  bufferOffset,
  checkTimeBase,
  lateDecodeStart,
  sampleToTick,
  tickToFrame,
  tickToSample,
  zoneEntries,
} from "@shared/sound/timing";

/** S09 stand-in: 1/240 000 s ticks (divisible by 24, 25, 30 and 48 kHz) at 30000/1001 fps. */
const tb = checkTimeBase({
  ticksPerSecond: 240000,
  frameRate: { numerator: 30000, denominator: 1001 },
});

describe("ticks to samples (41–42)", () => {
  it("validates the S09 time base", () => {
    expect(() =>
      checkTimeBase({
        ticksPerSecond: 0,
        frameRate: { numerator: 25, denominator: 1 },
      }),
    ).toThrow();
    expect(() =>
      checkTimeBase({
        ticksPerSecond: 1.5,
        frameRate: { numerator: 25, denominator: 1 },
      }),
    ).toThrow();
    expect(tickToFrame(240000, tb)).toBe(29); // 29.97 frames in one second
    expect(tickToFrame(240000 * 1001, tb)).toBe(30000);
  });

  it("is exact at 44.1 kHz where ticks do not divide evenly, with no drift over an hour", () => {
    expect(tickToSample(240000, tb, 44100)).toBe(44100);
    expect(tickToSample(1, tb, 44100)).toBe(0);
    // Summing one-tick steps in floating point drifts; absolute conversion does not.
    const hour = 240000 * 3600;
    expect(tickToSample(hour, tb, 44100)).toBe(44100 * 3600);
    let floatSum = 0;
    for (let i = 0; i < 100000; i++) floatSum += 44100 / 240000;
    expect(tickToSample(100000, tb, 44100)).toBe(18375);
    expect(Math.abs(floatSum - 18375)).toBeGreaterThan(0);
    expect(
      tickToSample(
        Number.MAX_SAFE_INTEGER,
        { ...tb, ticksPerSecond: 1_000_000_000 },
        48000,
      ),
    ).toBe(
      Number(
        (BigInt(Number.MAX_SAFE_INTEGER) * BigInt(48000)) /
          BigInt(1_000_000_000),
      ),
    );
    expect(() => tickToSample(-1, tb, 48000)).toThrow();
    expect(() => tickToSample(0.5, tb, 48000)).toThrow();
    for (const s of [0, 1, 44099, 44100, 1234567])
      expect(tickToSample(sampleToTick(s, tb, 44100), tb, 44100)).toBe(s);
  });
});

describe("envelopes and alignment (43–44)", () => {
  it("samples an envelope exactly at a control boundary", () => {
    const env = [
      { tick: 0, gain: 0 },
      { tick: 24000, gain: 1 },
      { tick: 48000, gain: 0.5 },
    ];
    expect(sampleEnvelope(env, 24000)).toBe(1);
    expect(sampleEnvelope(env, 12000)).toBe(0.5);
    expect(sampleEnvelope(env, 36000)).toBe(0.75);
    expect(sampleEnvelope(env, 99999)).toBe(0.5);
  });

  it("two impulses cued at the same tick start on the same sample at any rate", () => {
    for (const rate of [44100, 48000, 96000]) {
      const t = new CueTransport([
        { id: "click_a", emitterId: "a", tick: 120001, kind: "one_shot" },
        { id: "click_b", emitterId: "b", tick: 120001, kind: "one_shot" },
      ]);
      t.play();
      const fired = t.advance(240000);
      expect(fired.map((f) => f.cueId)).toEqual(["click_a", "click_b"]);
      const samples = fired.map((f) => tickToSample(f.tick, tb, rate));
      expect(samples[0]).toBe(samples[1]);
    }
  });
});

describe("pause, seek and backward seek (45–47)", () => {
  const cues = [
    { id: "bed", emitterId: "bed", tick: 0, kind: "start" as const },
    { id: "hit_1", emitterId: "fx", tick: 24000, kind: "one_shot" as const },
    { id: "hit_2", emitterId: "fx", tick: 96000, kind: "one_shot" as const },
  ];

  it("resumes a paused source from its last sample offset", () => {
    const t = new CueTransport(cues);
    t.play();
    t.advance(60000);
    const paused = t.pause();
    expect(t.advance(50000)).toEqual([]);
    expect(t.tick).toBe(60000);
    expect(bufferOffset(0, paused.tick, tb, 48000)).toBe(12000);
    t.play();
    expect(t.advance(36001).map((f) => f.cueId)).toEqual(["hit_2"]);
  });

  it("a forward seek across a cue does not play it", () => {
    const t = new CueTransport(cues);
    t.play();
    const s = t.seek(30000);
    expect(s.sustained.map((c) => c.id)).toEqual(["bed"]);
    expect(t.advance(10000)).toEqual([]);
  });

  it("a backward seek cancels what was scheduled and re-arms later cues", () => {
    const t = new CueTransport(cues);
    t.play();
    expect(t.advance(100000).map((f) => f.cueId)).toEqual([
      "bed",
      "hit_1",
      "hit_2",
    ]);
    const s = t.seek(10000);
    expect(s.cancel).toEqual(["bed", "hit_1", "hit_2"]);
    expect(t.advance(100000).map((f) => f.cueId)).toEqual(["hit_1", "hit_2"]);
  });
});

describe("zone entries and loops (48–49)", () => {
  const square = {
    id: "listening_room",
    outline: [
      { x: 0, z: 0 },
      { x: 2, z: 0 },
      { x: 2, z: 2 },
      { x: 0, z: 2 },
    ],
  };

  it("fires one entry per recorded outside-to-inside transition", () => {
    const path = [-1, 1, 1.5, 3, 1, 1, -1].map((x, i) => ({
      tick: i * 1000,
      position: { x, z: 1 },
    }));
    expect(zoneEntries(path, [square])).toEqual([
      { zoneId: "listening_room", tick: 1000 },
      { zoneId: "listening_room", tick: 4000 },
    ]);
    // Starting inside is not an entry.
    expect(
      zoneEntries([{ tick: 0, position: { x: 1, z: 1 } }], [square]),
    ).toEqual([]);
  });

  it("applies the S09 loop without firing a cue twice on a wrap", () => {
    const t = new CueTransport(
      [
        { id: "at_start", emitterId: "fx", tick: 1000, kind: "one_shot" },
        { id: "at_end", emitterId: "fx", tick: 5000, kind: "one_shot" },
      ],
      { startTick: 1000, endTick: 5000 },
    );
    t.play();
    t.seek(1000);
    const first = t.advance(4000);
    expect(first.map((f) => [f.cueId, f.pass])).toEqual([["at_start", 0]]);
    expect(t.tick).toBe(1000);
    const second = t.advance(1);
    expect(second.map((f) => [f.cueId, f.pass])).toEqual([["at_start", 1]]);
    // Advancing in uneven steps across several wraps gives exactly one fire per pass.
    const more = [...t.advance(3999), ...t.advance(2500), ...t.advance(5500)];
    expect(more.map((f) => f.pass)).toEqual([2, 3]);
    expect(() => new CueTransport([], { startTick: 5, endTick: 5 })).toThrow();
  });
});

describe("delayed decode (50)", () => {
  it("joins at the current playhead, waits if early, or skips if the stem has ended", () => {
    expect(lateDecodeStart(24000, 72000, 48000, tb, 48000)).toEqual({
      start: "now",
      offsetFrames: 9600,
    });
    expect(lateDecodeStart(24000, 12000, 48000, tb, 48000)).toEqual({
      start: "at_cue",
      inTicks: 12000,
    });
    expect(lateDecodeStart(0, 240000 * 2, 48000, tb, 48000)).toEqual({
      start: "skip",
      reason: "ended",
    });
  });
});
