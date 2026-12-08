import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { rigMvr } from '../../shared/export/mvr';
import type { Scene } from '../../shared/scene';
import rigs from '../../tests/fixtures/mvr/rigs.json';
const output = resolve(process.argv[2] ?? 'test-results/mvr');
await mkdir(output, { recursive: true });
for (const rig of rigs) {
  await writeFile(resolve(output, `${rig.id}.mvr`), rigMvr(rig.scene as Scene));
}
console.log(`Wrote ${rigs.length} representative MVR rigs to ${output}`);
