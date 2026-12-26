/** Agent entry point for the CPU compute recipes. The recipe id comes from the agent's own allowlist, through job.json. */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { synthesizeAmbience, type AmbienceParams } from './ambience';
import { fitMasks, type FitParams } from './fit';
import { directLight, type LightPoint } from './light';
import { measureTake } from './measure';

const dir = process.argv[2];
interface Job { recipe: { id: string; version: string }; params: unknown; inputs: { name: string; path: string }[]; outputs: { name: string; path: string }[] }
const job = JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8')) as Job;
const input = (name: string) => readFile(path.join(dir, job.inputs.find(i => i.name === name)!.path));
const json = (value: unknown) => Buffer.from(JSON.stringify(value));

const RUN: Record<string, () => Promise<Record<string, Uint8Array>>> = {
  'geometry.measure@1': async () => ({ measure: json(measureTake(await input('take'), (job.params as { takeDigest: string }).takeDigest)) }),
  'light.direct@1': async () => ({ light: json(directLight(await input('take'), job.params as { takeDigest: string; points: LightPoint[] })) }),
  'audio.ambience@1': async () => { const { wav, meta } = synthesizeAmbience(job.params as AmbienceParams); return { stem: wav, 'stem-meta': json(meta) }; },
  'native-calibrated-box-fit@1': async () => {
    const masks = await input('masks');
    return { fit: json(fitMasks(masks, job.params as FitParams, [{ name: 'masks', sha256: createHash('sha256').update(masks).digest('hex') }])) };
  },
};
try {
  const files = await RUN[`${job.recipe.id}@${job.recipe.version}`]();
  for (const slot of job.outputs) await writeFile(path.join(dir, slot.path), files[slot.name]);
} catch (e) {
  const err = e as Error & { code?: string };
  process.stderr.write(`refused ${err.code ?? err.name}: ${err.message}\n`);
  process.exit(2);
}
