/**
 * Agent side of `finish.image@1` (#1166): reads job.json and the verified take,
 * writes `finish` (PNG) and `finish-meta` (JSON) or nothing.
 *
 * It is not in the agent's list of recipes. An entry point that loads an
 * admitted model has to come first, or a machine would offer work it cannot do.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { engineDigest } from './engine';
import { finishStill, type FinishBackend } from './finish';

export async function runFinishRecipe(dir: string, backend: FinishBackend | null): Promise<void> {
  const job = JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8')) as { params: unknown; inputs: { name: string; path: string }[]; outputs: { name: string; path: string }[] };
  const file = (list: { name: string; path: string }[], name: string) => path.join(dir, list.find(x => x.name === name)!.path);
  try {
    const { png, metadata } = await finishStill(await readFile(file(job.inputs, 'take')), job.params, backend, await engineDigest());
    await writeFile(file(job.outputs, 'finish'), png);
    await writeFile(file(job.outputs, 'finish-meta'), JSON.stringify(metadata, null, 2));
    console.log(`checkpoint finished ${metadata.width}x${metadata.height}`);
  } catch (e) {
    // One line for the failed result: the code and the reason, never a stack.
    const err = e as Error & { code?: string };
    process.stderr.write(`refused ${err.code ?? err.name}: ${err.message}\n`);
    process.exitCode = 2;
  }
}
