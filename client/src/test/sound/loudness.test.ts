/** #1209. Test signals are made here; expected figures come from EBU Tech 3341 or from arithmetic. */
import { describe, expect, it } from "vitest";
import { CEILING, crossfadeLoop, integratedLoudness, KNEE, kWeighting, LIMIT_RANGE, limiterCurve, loopJoin, peakSummary, softLimit, stemLevel, TARGET_LUFS, truePeak } from "@shared/sound/loudness";
import { decodeProxy, encodeProxy } from "@shared/sound/proxy";
import { makeSynthesisFixture } from "@shared/sound/synthesis-fixture";
import { readWavInfo, readWavSamples, type WavInfo } from "@shared/sound/wav";

const db = (v: number) => 10 ** (v / 20);
const sine = (seconds: number, rate: number, level: number, hz = 1000, phase = 0) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => db(level) * Math.sin((2 * Math.PI * hz * i) / rate + phase));
const join = (...parts: Float32Array[]) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
function noise(n: number, seed = 1, level = 0.2) { let s = seed; return Float32Array.from({ length: n }, () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return level * (s / 2 ** 31 - 1); }); }
const rms = (c: ArrayLike<number>) => Math.sqrt(Array.from(c).reduce((s, v) => s + v * v, 0) / c.length);

describe("loudness (#1209)", () => {
  it("uses the published K weighting at 48 kHz", () => {
    const [shelf, high] = kWeighting(48000);
    [1.53512485958697, -2.69169618940638, 1.19839281085285].forEach((v, i) => expect(shelf.b[i]).toBeCloseTo(v, 8));
    [-1.69065929318241, 0.73248077421585].forEach((v, i) => expect(shelf.a[i]).toBeCloseTo(v, 8));
    [-1.99004745483398, 0.99007225036621].forEach((v, i) => expect(high.a[i]).toBeCloseTo(v, 8));
  });
  // EBU Tech 3341, integrated loudness, tolerance 0.1 LU.
  it.each([
    ["1", [[20, -23]], -23], ["2", [[20, -33]], -33], ["3", [[10, -36], [60, -23], [10, -36]], -23],
    ["4", [[10, -72], [10, -36], [60, -23], [10, -36], [10, -72]], -23], ["5", [[20, -26], [20.1, -20], [20, -26]], -23],
  ] as [string, [number, number][], number][])("meets EBU test %s at both rates", (_n, parts, want) => {
    for (const rate of [44100, 48000]) {
      const c = join(...parts.map(([s, level]) => sine(s, rate, level)));
      expect(Math.abs(integratedLoudness([c, c], rate)! - want)).toBeLessThan(0.1);
    }
  });
  // EBU Tech 3341 tests 15 to 18: tones at a quarter, a sixth and an eighth of the rate, +0.2 and −0.4 dB.
  it.each([[12000, 0, -6], [12000, 45, -6], [8000, 60, -6], [6000, 67.5, -6]])("finds the peak between samples of a %i Hz tone at %s°", (hz, phase, want) => {
    const c = sine(1, 48000, want, hz, (phase * Math.PI) / 180);
    // Faded so that starting and stopping adds no peak of its own.
    for (let i = 0; i < 4800; i++) { c[i] *= i / 4800; c[c.length - 1 - i] *= i / 4800; }
    const peak = truePeak([c], 48000);
    expect(peak).toBeLessThan(want + 0.2); expect(peak).toBeGreaterThan(want - 0.4);
  });
  it("says when there is nothing to measure", () => {
    expect(integratedLoudness([new Float32Array(48000)], 48000)).toBeNull();
    expect(integratedLoudness([sine(0.3, 48000, -20)], 48000)).toBeNull();
    expect(truePeak([new Float32Array(100)], 48000)).toBe(-Infinity);
    expect(stemLevel([new Float32Array(48000)], 48000, "bed")).toEqual({ integratedLufs: null, truePeakDbtp: null, gainDb: 0, limitedBy: "unmeasured" });
  });
  it("brings each class to its level, and stops at the peak ceiling", () => {
    const quiet = sine(2, 48000, -10), level = stemLevel([quiet], 48000, "bed");
    expect(level.limitedBy).toBe("target");
    expect(integratedLoudness([quiet.map((v) => v * db(level.gainDb))], 48000)).toBeCloseTo(TARGET_LUFS.bed, 1);
    const spiky = new Float32Array(48000); spiky[24000] = 0.9;
    const held = stemLevel([spiky], 48000, "one_shot");
    expect(held.limitedBy).toBe("peak");
    expect(held.truePeakDbtp! + held.gainDb).toBeLessThanOrEqual(-1);
  });
});

describe("loop join (#1209)", () => {
  const rate = 48000, wave = (n: number) => Float32Array.from({ length: n }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 440 * i) / rate));
  it("accepts a whole number of waves, plain noise and the ambience fixture", () => {
    expect(loopJoin([wave(48000)], rate)).toMatchObject({ ok: true });
    for (const seed of [1, 2, 3, 4, 5]) expect(loopJoin([noise(96000, seed)], rate).ok).toBe(true);
    const { loop } = makeSynthesisFixture(), info = readWavInfo(loop) as WavInfo;
    expect(loopJoin(readWavSamples(loop, info), rate).ok).toBe(true);
  });
  it("rejects a click, a change of level, and a click in one channel only", () => {
    expect(loopJoin([wave(48000 + 27)], rate)).toMatchObject({ ok: false, reason: "The loop clicks where it repeats" });
    const fading = noise(96000).map((v, i) => v * (1 - (0.9 * i) / 96000));
    expect(loopJoin([fading], rate)).toMatchObject({ ok: false, reason: "The loop changes level where it repeats" });
    expect(loopJoin([wave(48000), Float32Array.from(wave(48000), (v, i) => v + (0.1 * i) / 48000)], rate).ok).toBe(false);
    expect(loopJoin([wave(20)], rate)).toMatchObject({ ok: false, reason: "The loop is too short to check" });
  });
  it("makes a failing loop seamless with a crossfade, at the same level", () => {
    const bad = noise(96000).map((v, i) => v + 0.2 * Math.sin((2 * Math.PI * 1.3 * i) / rate)), fixed = crossfadeLoop([bad], 12000);
    const slow = Float32Array.from({ length: 96000 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 100.5 * i) / rate));
    expect(loopJoin([slow.slice(0, 95900)], rate).ok).toBe(false);
    expect(loopJoin(crossfadeLoop([slow.slice(0, 95900)], 12000), rate).ok).toBe(true);
    expect(fixed[0]).toHaveLength(84000);
    expect(loopJoin(fixed, rate).ok).toBe(true);
    const plain = crossfadeLoop([noise(96000)], 24000)[0];
    expect(20 * Math.log10(rms(plain.subarray(0, 24000)) / rms(plain.subarray(24000)))).toBeCloseTo(0, 0);
    expect(() => crossfadeLoop([noise(100)], 51)).toThrow(RangeError);
  });
});

describe("preview copies (#1209)", () => {
  it.each([[1, 48000, 48001], [2, 48000, 96000], [2, 44100, 30000], [1, 22050, 5000], [1, 8000, 1]])("keeps %i channel(s) at %i Hz for %i frames", (channels, rate, frames) => {
    const master = Array.from({ length: channels }, (_, c) => Float32Array.from({ length: frames }, (_v, i) => 0.4 * Math.sin((2 * Math.PI * (300 + 200 * c) * i) / rate)));
    const bytes = encodeProxy(master, rate), back = decodeProxy(bytes)!;
    expect(Math.abs(back.frames / back.sampleRate - frames / rate)).toBeLessThanOrEqual(1.001 / rate);
    expect(back.samples).toHaveLength(channels);
    if (frames > 20000) expect(bytes.length).toBeLessThan((frames * channels * 2) / 7);
    const step = rate / back.sampleRate;
    if (frames > 1000) back.samples.forEach((c, k) => {
      const error = c.slice(100, -100).map((v, i) => v - master[k][(i + 100) * step]);
      expect(20 * Math.log10(rms(error) / rms(master[k]))).toBeLessThan(-35);
    });
  });
  it("does not fold high sound back down", () => {
    const back = decodeProxy(encodeProxy([sine(1, 48000, -6, 17000)], 48000))!;
    expect(20 * Math.log10(rms(back.samples[0].slice(200, -200)))).toBeLessThan(-60);
  });
  it("reads only its own files", () => {
    const bytes = encodeProxy([noise(5000)], 48000);
    expect(decodeProxy(bytes.slice(0, -1))).toBeNull();
    expect(decodeProxy(makeSynthesisFixture().loop)).toBeNull();
    expect(decodeProxy(new Uint8Array(10))).toBeNull();
    expect(() => encodeProxy([noise(10), noise(9)], 48000)).toThrow();
  });
  it("sums a waveform up", () => {
    const c = new Float32Array(1000); c[10] = 1; c[990] = -0.5;
    const s = peakSummary([c], 10);
    expect(s).toEqual({ frames: 1000, low: [0, 0, 0, 0, 0, 0, 0, 0, 0, -64], high: [127, 0, 0, 0, 0, 0, 0, 0, 0, 0].map((v) => v + 0) });
  });
});

describe("preview limiter (#1209)", () => {
  it("leaves quiet sound alone, never clips, and never turns back", () => {
    let last = -Infinity;
    for (let x = -20; x <= 20; x += 0.01) { const y = softLimit(x); expect(Math.abs(y)).toBeLessThanOrEqual(CEILING); expect(y).toBeGreaterThanOrEqual(last); if (Math.abs(x) <= KNEE) expect(y).toBe(x); last = y; }
    const curve = limiterCurve();
    expect(curve[(curve.length - 1) / 2]).toBe(0);
    expect(curve[(curve.length - 1) / 2 + 512]).toBeCloseTo((512 / ((curve.length - 1) / 2)) * LIMIT_RANGE, 6);
  });
});
