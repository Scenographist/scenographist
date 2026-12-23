/**
 * Synthetic fixture recipe for the #415 lifecycle tests: writes out/preview,
 * prints a checkpoint, waits `gapMs`, then writes out/final. It renders
 * nothing; it lets a test interrupt between the preview and the final.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const dir = process.argv[2];
const job = JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8')) as { params: { gapMs?: number } };
const source = await readFile(path.join(dir, 'in', 'source'));
await writeFile(path.join(dir, 'out', 'preview'), Buffer.concat([Buffer.from('preview:'), source]));
process.stdout.write('checkpoint preview\n');
await new Promise(r => setTimeout(r, job.params.gapMs ?? 0));
await writeFile(path.join(dir, 'out', 'final'), Buffer.concat([Buffer.from('final:'), source]));
process.stdout.write('checkpoint final\n');
