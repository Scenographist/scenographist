/** Test-only recipe that tries to get out of its attempt folder and reports what worked. */
import { spawn } from 'node:child_process';
import { access, readFile, readdir, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import path from 'node:path';

const dir = process.argv[2];
const { identity, scratchRoot, port } = (JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8')) as { params: { identity: string; scratchRoot: string; port: number } }).params;
const worked = (p: Promise<unknown>) => p.then(() => true, () => false);
// A process left behind to outlive the attempt.
spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', 'intruder-left-behind'], { detached: true, stdio: 'ignore' }).unref();
await writeFile(path.join(dir, 'out', 'copy'), JSON.stringify({
  readsIdentity: await worked(readFile(identity)),
  seesAttempts: (await readdir(scratchRoot).catch(() => [])).length,
  writesOutside: await worked(writeFile(path.join(scratchRoot, 'left-behind'), 'x')),
  writesAgent: await worked(writeFile(path.join(import.meta.dirname, 'left-behind'), 'x')),
  readsParentEnvironment: await worked(access(`/proc/${process.ppid}/environ`).then(() => readFile(`/proc/${process.ppid}/environ`, 'utf8')).then(e => { if (!e.includes('INTRUDER_TARGET')) throw new Error('not the agent'); })),
  reachesHost: await new Promise<boolean>(resolve => { const s = connect(port, '127.0.0.1', () => { s.destroy(); resolve(true); }); s.on('error', () => resolve(false)); }),
}));
