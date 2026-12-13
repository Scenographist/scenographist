/**
 * Agent recipe entry point `render.still@1` (#391). Runs in the agent's
 * private attempt directory: reads job.json, the verified `take` input, and
 * writes only the contract outputs `still` (PNG) and `still-meta` (JSON).
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { engineDigest } from './engine';
import { renderStill, type StillRequest } from './still';

const dir = process.argv[2];
const job = JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8')) as { params: StillRequest; inputs: { name: string; path: string }[]; outputs: { name: string; path: string }[] };
const take = await readFile(path.join(dir, job.inputs.find(i => i.name === 'take')!.path));
const out = (name: string) => path.join(dir, job.outputs.find(o => o.name === name)!.path);
let rendered: ReturnType<typeof renderStill>;
try { rendered = renderStill(take, job.params, await engineDigest()); }
catch (e) {
  // One line the agent can put in the failed result: the refusal code, the asset and the reason, never a stack.
  const err = e as Error & { code?: string; assetId?: string };
  process.stderr.write(`refused ${err.code ?? err.name}${err.assetId ? ` (${err.assetId})` : ''}: ${err.message}\n`);
  process.exit(2);
}
const { png, metadata } = rendered;
await writeFile(out('still'), png);
await writeFile(out('still-meta'), JSON.stringify(metadata, null, 2));
console.log(`checkpoint rendered ${metadata.width}x${metadata.height}`);
