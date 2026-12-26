/** Test-only recipe `fixture.hog@1`: tries to take more than it was given. Runs only inside a test's own control group and namespaces. */
import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2], out = path.join(dir, 'out/copy'), chunk = Buffer.alloc(4 * 1024 * 1024, 1);
const { params } = JSON.parse(readFileSync(path.join(dir, 'job.json'), 'utf8')) as { params: { mode: string } };
const tried = (work: () => unknown) => { try { work(); return true; } catch { return false; } };
const modes: Record<string, () => unknown> = {
  memory: () => { const held: Buffer[] = []; for (;;) held.push(Buffer.alloc(chunk.length, 1)); },
  /** Many small processes, each far below any per-process limit. */
  'shared-memory': () => { for (let i = 0; i < 12; i++) spawn(process.execPath, ['-e', 'globalThis.x=Buffer.alloc(5e7,1);setInterval(()=>{},1e3)'], { stdio: 'ignore' }); setInterval(() => {}, 1000); },
  /** Each copy starts two more and leaves its parent. Bounded by the control group; the depth is a second stop. */
  processes: () => {
    const grow = 'g(){ [ "$1" -gt 9 ] && exec sleep 20; g $(($1+1)) & g $(($1+1)) & wait; }; g 0';
    const shell = spawn('/bin/sh', ['-c', grow], { stdio: 'ignore', detached: true });
    shell.on('error', () => process.exit(1));
    setTimeout(() => process.exit(1), 1500);
  },
  disk: () => { for (;;) appendFileSync(path.join(dir, 'junk'), chunk); },
  files: () => { for (let i = 0; ; i++) closeSync(openSync(path.join(dir, `f${i}`), 'w')); },
  /** The file exists for less than one sample. */
  'brief-disk': () => { for (let i = 0; i < 40; i++) appendFileSync(path.join(dir, 'junk'), chunk); },
  output: () => { writeFileSync(out, 'x'); truncateSync(out, 20 * 1024 * 1024); },
  link: () => symlinkSync('/etc/passwd', out),
  cpu: () => { for (;;); },
  'many-cpu': () => { for (let i = 0; i < 4; i++) spawn('/bin/sh', ['-c', 'while :; do :; done'], { stdio: 'ignore' }); setInterval(() => {}, 1000); },
  /** Two busy processes for two seconds. */
  busy: () => { spawn('/bin/sh', ['-c', 'while :; do :; done'], { stdio: 'ignore' }); const end = Date.now() + 2000; while (Date.now() < end); writeFileSync(out, 'ok'); process.exit(0); },
  stuck: () => { for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(s, () => {}); spawn('/bin/sh', ['-c', "trap '' TERM INT HUP; while :; do sleep 1; done"], { stdio: 'ignore', detached: true }).unref(); setInterval(() => {}, 1000); },
  /** Ends well, but leaves a process that would go on writing the output. */
  lingering: () => { writeFileSync(out, 'final'); spawn('/bin/sh', ['-c', `while :; do echo late > ${out}; done`], { stdio: 'ignore', detached: true }).unref(); setTimeout(() => { writeFileSync(out, 'final'); process.exit(0); }, 200); },
  chatter: () => { const line = `checkpoint ${'x'.repeat(50)}\n`.repeat(1000); for (let i = 0; i < 200; i++) process.stdout.write(line); process.stderr.write('y'.repeat(5_000_000)); writeFileSync(out, 'ok'); },
  /** What the recipe can see of its own limits and of the folder that outputs are copied to. */
  look: () => writeFileSync(out, JSON.stringify({
    changesInput: tried(() => appendFileSync(path.join(dir, 'in/source'), 'x')), changesJob: tried(() => writeFileSync(path.join(dir, 'job.json'), '{}')),
    opensSupervisor: ['fd/9', 'root', 'cwd'].filter(p => tried(() => readdirSync(`/proc/1/${p}/`)) || tried(() => writeFileSync(`/proc/1/${p}/x`, 'x'))), holdsOutputFolder: tried(() => writeFileSync('/proc/self/fd/9/x', 'x')),
    seesGroups: existsSync('/sys/fs/cgroup'), growsDisk: tried(() => mkdirSync('/sys/x')),
  })),
};
modes[params.mode]();
