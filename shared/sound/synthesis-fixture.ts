import { encodeWav16 } from "./wav";

const SAMPLE_RATE = 48_000;
const FRAMES = SAMPLE_RATE * 2;

/** Authored synthesis for offline evaluation. This fixture clock is one tick per sample. */
export function makeSynthesisFixture() {
  const loop = new Float32Array(FRAMES);
  const cue = new Float32Array(FRAMES);
  for (let frame = 0; frame < FRAMES; frame++) {
    const phase = (frame % 960) / 960;
    loop[frame] = (1 - 4 * Math.abs(phase - 0.5)) / 8;
  }
  // The one-shot has its own stem, so the timing test can detect its first
  // nonzero sample independently of the continuous ambience.
  for (let age = 0; age < 2400; age++) {
    const magnitude = (1 - age / 2400) / 4;
    cue[SAMPLE_RATE + age] = age % 240 < 120 ? magnitude : -magnitude;
  }
  return {
    evidence: "authored-cpu-fixture" as const,
    ticksPerSecond: SAMPLE_RATE,
    cueTick: SAMPLE_RATE,
    loop: encodeWav16([loop], SAMPLE_RATE),
    cue: encodeWav16([cue], SAMPLE_RATE),
  };
}
