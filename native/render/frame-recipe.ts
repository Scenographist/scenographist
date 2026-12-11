/**
 * Agent recipe entry point `render.frame@1` (#392): one frame of a shot. Inputs
 * `take` and `plan`; parameter `frameIndex`; outputs `frame` (EXR) and
 * `frame-meta` (JSON). Frame jobs and their retries are separate from the
 * parent shot, which assembles and publishes once all frames validate.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { engineDigest } from './engine';
import { renderFrame } from './frame';
import type { ShotPlan } from './shot';
import { readTake } from './take-manifest';

const dir = process.argv[2];
const job = JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8')) as { params: { frameIndex: number }; inputs: { name: string; path: string }[]; outputs: { name: string; path: string }[] };
const input = (name: string) => readFile(path.join(dir, job.inputs.find(i => i.name === name)!.path));
const out = (name: string) => path.join(dir, job.outputs.find(o => o.name === name)!.path);
try {
  const plan = JSON.parse((await input('plan')).toString('utf8')) as ShotPlan;
  const take = readTake(await input('take'), plan.take.takeDigest);
  const { exr, meta } = renderFrame(take, plan, job.params.frameIndex, await engineDigest());
  await writeFile(out('frame'), exr);
  await writeFile(out('frame-meta'), JSON.stringify(meta, null, 2));
} catch (e) {
  const err = e as Error & { code?: string; assetId?: string };
  process.stderr.write(`refused ${err.code ?? err.name}${err.assetId ? ` (${err.assetId})` : ''}: ${err.message}\n`);
  process.exit(2);
}
