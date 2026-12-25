/**
 * Audio recipe `audio.ambience@1` (#393): a seamless ambience made from sine
 * waves. No model, no weights, no recording. Every wave completes whole cycles
 * in the loop, so the last sample runs into the first. The same seed gives the
 * same bytes on the same Node build; another machine's Math.sin may differ in
 * the last bit, so a frozen take keeps the stem, not the seed.
 */
import { createHash } from 'node:crypto';
import { encodeWav16 } from '../../shared/sound/wav';
import { mulberry32 } from '../render/math';

export const SAMPLE_RATE = 48_000;
export interface AmbienceParams { seed: number; frames: number; peak: number; lowHz: number; highHz: number }
const WAVES = 48;

export function synthesizeAmbience(p: AmbienceParams) {
  const whole = (n: unknown, min: number, max: number) => Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= max;
  if (!whole(p.seed, 0, 0xffffffff) || !whole(p.frames, SAMPLE_RATE / 10, SAMPLE_RATE * 60)) throw new Error('Seed or length is out of range');
  if (!(p.peak > 0 && p.peak <= 1) || !(p.lowHz >= 20 && p.highHz > p.lowHz && p.highHz <= 16_000)) throw new Error('Peak or frequency range is out of range');
  const random = mulberry32(p.seed), seconds = p.frames / SAMPLE_RATE, mix = new Float64Array(p.frames);
  for (let w = 0; w < WAVES; w++) {
    const hz = p.lowHz * (p.highHz / p.lowHz) ** random(), cycles = Math.max(1, Math.round(hz * seconds)), phase = random() * 2 * Math.PI, gain = (0.5 + random()) / Math.sqrt(cycles);
    // The remainder keeps the angle small, so late samples are as exact as early ones.
    for (let i = 0; i < p.frames; i++) mix[i] += gain * Math.sin(phase + (2 * Math.PI * ((cycles * i) % p.frames)) / p.frames);
  }
  const loudest = mix.reduce((n, x) => Math.max(n, Math.abs(x)), 0), samples = Float32Array.from(mix, x => (x / loudest) * p.peak);
  const wav = encodeWav16([samples], SAMPLE_RATE);
  let step = 0, sum = 0;
  for (let i = 0; i < p.frames; i++) { sum += samples[i] ** 2; if (i) step = Math.max(step, Math.abs(samples[i] - samples[i - 1])); }
  return { wav, meta: {
    schema: 'scenographist.ambience/1' as const, evidence: 'cpu-reference' as const, method: 'additive-sines/1' as const,
    model: null, sources: 'none: every sample is computed from the parameters below', params: { seed: p.seed, frames: p.frames, peak: p.peak, lowHz: p.lowHz, highHz: p.highHz },
    sampleRate: SAMPLE_RATE, channels: 1, frames: p.frames, sha256: createHash('sha256').update(wav).digest('hex'),
    peak: samples.reduce((n, x) => Math.max(n, Math.abs(x)), 0), rms: Math.sqrt(sum / p.frames),
    /** Jump from the last sample to the first, and the largest jump anywhere else. */
    seamStep: Math.abs(samples[0] - samples[p.frames - 1]), largestStep: step,
  } };
}
