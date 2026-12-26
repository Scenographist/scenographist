/** Test only: starts a stuck recipe under a 3-second watchdog and sets no timer of its own. The test then stops this process. */
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentConfig } from '../config';
import { recipeCommand, RECIPE_ENV } from '../isolation';
import { limitedGroup } from '../limits';

const config = JSON.parse(await readFile(process.argv[2], 'utf8')) as AgentConfig, dir = path.join(config.scratchRoot, 'frozen');
for (const f of ['in', 'out']) await mkdir(path.join(dir, f), { recursive: true });
await writeFile(path.join(dir, 'job.json'), '{}');
const group = await limitedGroup(config.recipeCgroup!, { memoryBytes: 200 * 1024 ** 2, processes: 40, tasks: 40, cpuMs: 60_000, cpus: 1 }, 3000);
const { file, args } = group.wrap(recipeCommand(config, dir, [process.execPath, path.join(import.meta.dirname, '../limits-probe.mjs'), 'deadline'], { bytes: 8 * 1024 ** 2, outputs: [] }));
const child = spawn(file, args, { cwd: dir, env: RECIPE_ENV(dir), stdio: 'ignore', detached: true });
setTimeout(() => console.log(child.pid), 700);
setInterval(() => {}, 1000);
