/** A stand-in for an image model (#1166). It tints the still and adds grain. It is not a model, and its pictures say nothing about one. */
import { createHash } from 'node:crypto';
import type { FinishBackend, ModelRef } from '../finish';
import { mulberry32 } from '../math';

const fake = (id: string): ModelRef => ({ id, revision: 'fixture-1', digest: createHash('sha256').update(id).digest('hex') });
export const FAKE_MODEL = fake('fake-image-model'), FAKE_ADAPTER = fake('fake-house-style');

type Made = Awaited<ReturnType<FinishBackend['run']>>;
export function fakeFinish(spoil: (made: Made) => Made = m => m, adapters: ModelRef[] = []): FinishBackend & { runs: number } {
  return {
    name: 'fake-finish', version: '1', evidence: 'fixture', model: FAKE_MODEL, adapters, runs: 0,
    async run(c, r) {
      this.runs++;
      const seed = createHash('sha256').update(`${r.seed}\0${r.prompt}\0${r.negativePrompt ?? ''}`).digest().readUInt32LE(0), random = mulberry32(seed), tint = [255, 214, 170];
      const rgb = Uint8Array.from(c.base, (v, i) => Math.min(255, Math.max(0, v + r.strength * ((v * tint[i % 3]) / 255 - v) + (random() - 0.5) * 24 * r.strength + 6)));
      return spoil({ width: c.width, height: c.height, rgb, peakMemoryBytes: null });
    },
  };
}
