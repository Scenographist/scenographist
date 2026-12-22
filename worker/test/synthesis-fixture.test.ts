import { describe, expect, it } from "vitest";
import { makeSynthesisFixture } from "../../shared/sound/synthesis-fixture";
import { readWavInfo, readWavSamples } from "../../shared/sound/wav";

describe("offline spatial audio synthesis fixture", () => {
  it("encodes deterministic two-second mono 48 kHz PCM16 stems", () => {
    const first = makeSynthesisFixture();
    expect(first).toEqual(makeSynthesisFixture());
    expect(first.evidence).toBe("authored-cpu-fixture");
    for (const stem of [first.loop, first.cue]) {
      const info = readWavInfo(stem);
      expect(info).toMatchObject({ channels: 1, sampleRate: 48000, bitsPerSample: 16, frames: 96000 });
      expect(stem.length).toBe(44 + 192_000);
    }
  });

  it("holds the loop seam within 18 PCM units and places the one-shot at the exact sample", () => {
    const fixture = makeSynthesisFixture();
    const decode = (stem: Uint8Array) => {
      const info = readWavInfo(stem);
      if ("problem" in info) throw new Error(info.problem);
      return readWavSamples(stem, info)[0];
    };
    const loop = decode(fixture.loop);
    const cue = decode(fixture.cue);
    expect(Math.abs(loop[0] - loop[loop.length - 1]) * 32768).toBeLessThanOrEqual(18);
    expect(fixture.cueTick / fixture.ticksPerSecond).toBe(1);
    expect(cue.findIndex((sample) => sample !== 0)).toBe(fixture.cueTick);
    expect(cue.slice(fixture.cueTick + 2400).every((sample) => sample === 0)).toBe(true);
    expect([loop, cue].every((samples) => samples.every((sample) => Math.abs(sample) <= 0.25))).toBe(true);
  });
});
