/**
 * #387 playback synchronisation (11–20) against S09's landed clock
 * (shared/playback). Clock readings are a fake AudioContext time; audio is
 * never produced. Fixture results, not acceptance.
 */
import { describe, expect, it } from "vitest";
import { Playback, Recorder, gainAt } from "@shared/playback/engine";
import type { Score } from "@shared/playback/score";
import {
  TICKS_PER_SECOND,
  framesToTicks,
  seconds,
} from "@shared/playback/ticks";
import {
  fireSamples,
  s09TimeBase,
  soundFiresFromPlayback,
  sustainedAfterSeek,
} from "@shared/sound/take-sound";
import { tickToSample, type Cue } from "@shared/sound/timing";
import {
  TakeScheduler,
  type ScheduleEntry,
  type VoiceSink,
} from "@/lib/sound/take-clock";

const NTSC = { num: 24000, den: 1001 };
const TB = s09TimeBase({ num: 25, den: 1 });
const RATE = 48000;

function clock(start = 0) {
  let t = start;
  return {
    now: () => t,
    set: (s: number) => (t = s),
    add: (s: number) => (t += s),
  };
}
function recordingSink() {
  const calls: string[] = [];
  const sink: VoiceSink = {
    start: (e, c, when, off) =>
      calls.push(`start ${e} ${c} @${when.toFixed(9)} +${off}`),
    stop: (e, when) => calls.push(`stop ${e} @${when.toFixed(9)}`),
  };
  return { sink, calls };
}
const starts = (log: ScheduleEntry[]) => log.filter((e) => e.type === "start");

function score(): Score {
  return {
    version: 1,
    frameRate: NTSC,
    durationTicks: seconds(20),
    tracks: [
      {
        id: "trk-gain-arrival",
        target: { kind: "media", id: "media/arrival.wav" },
        param: "gain",
        base: 0,
      },
      {
        id: "trk-gain-dwell",
        target: { kind: "media", id: "media/dwell.wav" },
        param: "gain",
        base: 0,
      },
      {
        id: "trk-light",
        target: { kind: "light", id: "light-a" },
        param: "intensity",
        base: 0,
      },
    ],
    cues: [
      {
        id: "cue-arrival",
        order: 0,
        trigger: { type: "time", at: framesToTicks(24, NTSC) },
        changes: [
          {
            trackId: "trk-gain-arrival",
            curve: "linear",
            points: [{ at: seconds(1), value: 0.5 }],
          },
        ],
      },
      {
        id: "cue-transition",
        order: 0,
        trigger: { type: "time", at: framesToTicks(48, NTSC) },
        changes: [
          {
            trackId: "trk-gain-dwell",
            curve: "step",
            points: [{ at: 0, value: 0.8 }],
          },
        ],
      },
      {
        id: "cue-light",
        order: 1,
        trigger: { type: "time", at: framesToTicks(48, NTSC) },
        changes: [
          {
            trackId: "trk-light",
            curve: "step",
            points: [{ at: 0, value: 1 }],
          },
        ],
      },
    ],
  } as Score;
}
const BINDINGS = [
  {
    cueId: "cue-arrival",
    emitterId: "emitter-arrival",
    kind: "start" as const,
  },
  {
    cueId: "cue-transition",
    emitterId: "emitter-dwell",
    kind: "one_shot" as const,
  },
];

describe("S09 cue trace (11–12)", () => {
  it("consumes S09's fire log through the supported interface; lighting cues are ignored and chased fires never sound", () => {
    const p = new Playback(score());
    const rec = new Recorder(p);
    rec.input({ kind: "play" });
    p.advance(seconds(3));
    const fires = soundFiresFromPlayback(p.fires, BINDINGS);
    expect(fires.map((f) => [f.cueId, f.emitterId, f.tick])).toEqual([
      ["cue-arrival", "emitter-arrival", framesToTicks(24, NTSC)],
      ["cue-transition", "emitter-dwell", framesToTicks(48, NTSC)],
    ]);
    // S09 gain tracks stay distinct per target (26).
    expect(
      gainAt(p.score, p.fires, seconds(3)).map((g) => [g.trackId, g.value]),
    ).toEqual([
      ["trk-gain-arrival", 0.5],
      ["trk-gain-dwell", 0.8],
    ]);
    const q = new Playback(score());
    q.apply({ kind: "seek", to: seconds(2.5) });
    expect(q.fires.every((f) => f.chased)).toBe(true);
    expect(soundFiresFromPlayback(q.fires, BINDINGS)).toEqual([]);
    expect(sustainedAfterSeek(q.fires, BINDINGS, seconds(2.5))).toEqual([
      "emitter-arrival",
    ]);
  });

  it("puts a cue at a 24000/1001 frame on the exact sample, at 48 kHz and 44.1 kHz", () => {
    const tb = s09TimeBase(NTSC);
    expect(tb.ticksPerSecond).toBe(TICKS_PER_SECOND);
    // Frame 24 at 24000/1001 fps is 1.001 s: 48 048 samples at 48 kHz; 44 144.1 → 44 144 at 44.1 kHz (floor).
    const tick = framesToTicks(24, NTSC);
    expect(tick).toBe(706_305_600);
    expect(tickToSample(tick, tb, 48000)).toBe(48048);
    expect(tickToSample(tick, tb, 44100)).toBe(44144);
    // Frame 1 is 1001/24000 s: 2002 samples at 48 kHz, 1839.3375 → 1839 at 44.1 kHz.
    expect(tickToSample(framesToTicks(1, NTSC), tb, 48000)).toBe(2002);
    expect(tickToSample(framesToTicks(1, NTSC), tb, 44100)).toBe(1839);
    const p = new Playback(score());
    p.apply({ kind: "play" });
    p.advance(seconds(3));
    expect(
      fireSamples(soundFiresFromPlayback(p.fires, BINDINGS), tb, 48000).map(
        (f) => f.sample,
      ),
    ).toEqual([48048, 96096]);
  });
});

const cues: Cue[] = [
  { id: "bed_in", emitterId: "bed", tick: 0, kind: "start" },
  { id: "hit", emitterId: "click", tick: seconds(0.5), kind: "one_shot" },
];

function scheduler(
  stems: Record<string, number | "pending" | "missing">,
  c = clock(2.5),
  extra: Partial<ConstructorParameters<typeof TakeScheduler>[0]> = {},
) {
  const r = recordingSink();
  const s = new TakeScheduler({
    cues,
    timeBase: TB,
    sampleRate: RATE,
    clock: c,
    sink: r.sink,
    stems,
    lookahead: 0.1,
    ...extra,
  });
  return { s, c, calls: r.calls };
}

describe("binding the preview to the audio clock (13–18)", () => {
  it("anchors cue start times to the audio context timestamp at play (13)", () => {
    const { s, c } = scheduler({ bed: 96000, click: 4800 });
    expect(s.play("press-1")).toBe("started");
    c.add(0.45);
    s.pump();
    expect(starts(s.log).map((e) => [e.cueId, e.when, e.sample])).toEqual([
      ["bed_in", 2.5, 0],
      ["hit", 3.0, 24000],
    ]);
  });

  it("a duplicate play intent schedules once (14)", () => {
    const { s, calls } = scheduler({ bed: 96000, click: 4800 });
    expect(s.play("press-1")).toBe("started");
    expect(s.play("press-1")).toBe("duplicate");
    expect(s.play("key-g")).toBe("duplicate");
    expect(calls.filter((c) => c.startsWith("start bed"))).toHaveLength(1);
  });

  it("a stem decoded late joins at the intended offset (15)", () => {
    const { s, c, calls } = scheduler({ bed: "pending", click: 4800 });
    s.play("p");
    expect(s.log[0]).toEqual({
      type: "wait",
      emitterId: "bed",
      cueId: "bed_in",
      reason: "decoding",
    });
    c.add(0.25);
    s.decoded("bed", 96000);
    expect(calls.at(-1)).toBe("start bed bed_in @2.750000000 +12000");
  });

  it("pausing while a decode is pending starts nothing until play, then joins from the paused position (16)", () => {
    const { s, c, calls } = scheduler({ bed: "pending", click: 4800 });
    s.play("p");
    c.add(0.2);
    expect(s.pause()).toEqual({ tick: seconds(0.2), pass: 0 });
    s.decoded("bed", 96000);
    expect(calls.filter((x) => x.startsWith("start bed"))).toEqual([]);
    c.add(5); // time passes while paused
    s.play("p2");
    expect(calls.filter((x) => x.startsWith("start bed"))).toEqual([
      "start bed bed_in @7.700000000 +9600",
    ]);
  });

  it("a seek across active and missing stems starts what exists at its offset and names what is missing (17)", () => {
    const two: Cue[] = [
      ...cues,
      { id: "drone_in", emitterId: "drone", tick: seconds(0.1), kind: "start" },
    ];
    const { s, c } = scheduler(
      { bed: 96000, click: 4800, drone: "missing" },
      clock(1),
      { cues: two },
    );
    s.play("p");
    c.add(0.05);
    s.pump();
    s.seek(seconds(1.5));
    const after = s.log.slice(s.log.findIndex((e) => e.type === "stop"));
    expect(after).toEqual([
      { type: "stop", emitterId: "bed", sample: 2400, when: 1.05 },
      {
        type: "start",
        emitterId: "bed",
        cueId: "bed_in",
        pass: 0,
        sample: 72000,
        offsetFrames: 72000,
        when: 1.05,
      },
      {
        type: "skip",
        emitterId: "drone",
        cueId: "drone_in",
        reason: "missing",
      },
    ]);
    // The one-shot at 0.5 s was skipped over and never sounds late.
    c.add(1);
    s.pump();
    expect(starts(s.log).filter((e) => e.cueId === "hit")).toEqual([]);
  });

  it("start and stop offsets are whole sample counts from the anchor (18)", () => {
    const { s, c } = scheduler({ bed: 96000, click: 4800 }, clock(10));
    s.play("p");
    c.add(1.2345);
    s.pump();
    s.pause();
    for (const e of s.log)
      if (e.type === "start" || e.type === "stop")
        expect(Number.isInteger(e.sample)).toBe(true);
    const stop = s.log.find((e) => e.type === "stop")!;
    expect(stop).toMatchObject({ sample: Math.round(1.2345 * RATE) });
    // 1.2345 s is 59 256 samples at 48 kHz and exactly seconds(1.2345) ticks.
    expect(s.position()).toEqual({ tick: seconds(1.2345), pass: 0 });
  });
});

describe("loops and the silent path (19–20)", () => {
  it("five fixture loops drift by zero samples", () => {
    const loop = { startTick: 0, endTick: seconds(1) };
    const one: Cue[] = [
      { id: "hit", emitterId: "click", tick: seconds(0.5), kind: "one_shot" },
    ];
    const { s, c } = scheduler({ click: 4800 }, clock(3.25), {
      cues: one,
      loop,
    });
    s.play("p");
    // Irregular display updates: 60 Hz with jitter.
    let k = 0;
    while (c.now() < 3.25 + 5.6) {
      c.add(1 / 60 + ((k++ % 3) - 1) * 0.003);
      s.pump();
    }
    const hits = starts(s.log);
    expect(hits.map((h) => h.pass)).toEqual([0, 1, 2, 3, 4, 5]);
    const drift = hits.map(
      (h, i) => Math.round((h.when - 3.25) * RATE) - (24000 + 48000 * i),
    );
    expect(drift).toEqual([0, 0, 0, 0, 0, 0]);
    expect(hits.map((h) => h.sample)).toEqual([
      24000, 72000, 120000, 168000, 216000, 264000,
    ]);
  });

  it("the inert silent path reports the same position as the audible one", () => {
    const a = scheduler({ bed: 96000, click: 4800 }, clock(4));
    const silent = new TakeScheduler({
      cues,
      timeBase: TB,
      sampleRate: RATE,
      clock: a.c,
      sink: { start() {}, stop() {} },
      stems: { bed: 96000, click: 4800 },
    });
    a.s.play("p");
    silent.play("p");
    const seen: [unknown, unknown][] = [];
    for (const step of [0.01, 0.3, 0.0207, 1.5]) {
      a.c.add(step);
      a.s.pump();
      silent.pump();
      seen.push([a.s.position(), silent.position()]);
    }
    for (const [x, y] of seen) expect(y).toEqual(x);
    expect(a.s.pause()).toEqual(silent.pause());
  });
});
