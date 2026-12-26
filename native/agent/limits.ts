/**
 * Limits the kernel enforces on a running recipe (#448).
 *
 * | Limit            | Enforced by                                                        |
 * | memory           | control group; includes the attempt's files, which live in memory  |
 * | processes        | control group; counts threads too                                  |
 * | disk             | a file system of fixed size; nothing else is writable              |
 * | output size      | checked before a file leaves that file system                      |
 * | network          | a namespace without one (isolation.ts)                             |
 * | processors       | control group; all processes together get this many at most        |
 * | run time         | a watchdog process outside the recipe, which works without the     |
 * |                  | agent. Its end ends the process namespace, so nothing is left.     |
 *
 * Processors times run time is therefore a hard limit on processor time. A
 * lower `cpuMs` is reached earlier, but only by the agent reading the kernel's count.
 *
 * `recipeCgroup` names a control group this agent alone may manage. The probe
 * runs real overruns under it and does not trust that a setting was accepted.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readdir, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './config';
import { recipeCommand, RECIPE_ENV } from './isolation';
import type { RecipeEntry } from './recipes';
import type { RecipeLimits } from './usage';

const MOUNT = '/sys/fs/cgroup', PREFIX = 'recipe-', MiB = 1024 ** 2;
/** How long after its limit a recipe is still alive at most, if the agent does not act. */
export const WATCHDOG_GRACE_MS = 5000;
const PERIOD_US = 100_000;
const quota = (l: RecipeLimits) => Math.max(1000, Math.round(l.cpus * PERIOD_US));
/** Exit codes of isolate.sh that say what stopped the recipe. */
export const SCRATCH_FULL = 75, OUTPUT_TOO_LARGE = 76;

/** Work that must not start where the kernel cannot hold these limits. A rented machine without them does not start at all (posture.ts). */
export const needsEnforcedLimits = (recipe: Pick<RecipeEntry, 'device' | 'enforcedLimits'>, asked?: boolean) => !!asked || !!recipe.enforcedLimits || recipe.device === 'gpu';

interface Files { folders: string[]; memory: string; set: [folder: number, file: string, value: (l: RecipeLimits) => string, optional?: true][]; memoryKills: [number, string]; taskRefusals: [number, string]; cpu(text: string): number; cpuFile: [number, string] }
/** Version 2 has one folder for every controller, version 1 one for each. */
async function layout(root: string): Promise<Files> {
  // The group itself may not exist yet, so the top of the tree counts too.
  const isV2 = (folder: string) => access(path.join(folder, 'cgroup.controllers')).then(() => true, () => false);
  if (await isV2(root) || await isV2(MOUNT)) return {
    folders: [root], memory: 'memory.max',
    set: [[0, 'memory.max', l => String(l.memoryBytes)], [0, 'memory.swap.max', () => '0', true], [0, 'memory.oom.group', () => '1'], [0, 'pids.max', l => String(l.tasks)], [0, 'cpu.max', l => `${quota(l)} ${PERIOD_US}`]],
    memoryKills: [0, 'memory.events'], taskRefusals: [0, 'pids.events'],
    cpuFile: [0, 'cpu.stat'], cpu: text => Number(/^usage_usec (\d+)/m.exec(text)?.[1]) / 1000,
  };
  const name = path.relative(MOUNT, root), at = async (c: string) => path.join(await realpath(path.join(MOUNT, c)), name);
  return {
    folders: await Promise.all(['memory', 'pids', 'cpuacct', 'cpu'].map(at)), memory: 'memory.limit_in_bytes',
    set: [[0, 'memory.limit_in_bytes', l => String(l.memoryBytes)], [0, 'memory.memsw.limit_in_bytes', l => String(l.memoryBytes), true], [1, 'pids.max', l => String(l.tasks)], [3, 'cpu.cfs_period_us', () => String(PERIOD_US)], [3, 'cpu.cfs_quota_us', l => String(quota(l))]],
    memoryKills: [0, 'memory.oom_control'], taskRefusals: [1, 'pids.events'],
    cpuFile: [2, 'cpuacct.usage'], cpu: text => Number(text) / 1e6,
  };
}

export interface LimitedGroup {
  /** Runs a command inside the group. If it cannot enter, the command does not start. */
  wrap(command: { file: string; args: string[] }): { file: string; args: string[] };
  cpuMs(): Promise<number>;
  /** What the kernel had to stop, if anything. */
  stopped(): Promise<{ memory: boolean; tasks: boolean }>;
  /** Whether every process inside has ended. The kernel needs a moment after the first one. */
  empties(): Promise<boolean>;
  /** Ends everything inside and removes the group. */
  remove(): Promise<void>;
}

const removeGroup = async (folder: string) => {
  for (let i = 0; i < 100; i++) {
    const pids = await readFile(path.join(folder, 'cgroup.procs'), 'utf8').catch(() => null);
    if (pids === null) return;
    for (const pid of pids.split('\n').filter(Boolean)) try { process.kill(Number(pid), 'SIGKILL'); } catch { /* ended */ }
    if (await rmdir(folder).then(() => true, () => false)) return;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error(`Control group ${path.basename(folder)} could not be emptied`);
};

/** Ends and removes what an earlier run of this agent left behind, and lets the group hold limits. */
export async function prepareGroups(root: string) {
  const { folders } = await layout(root);
  for (const folder of folders) {
    await mkdir(folder, { recursive: true });
    for (const name of await readdir(folder)) if (name.startsWith(PREFIX)) await removeGroup(path.join(folder, name));
  }
  await writeFile(path.join(root, 'cgroup.subtree_control'), '+memory +pids +cpu').catch(() => { /* version 1, or already allowed; the probe decides */ });
}

/** `runMs`: when the watchdog ends the recipe, whatever the agent does. */
export async function limitedGroup(root: string, limits: RecipeLimits, runMs: number): Promise<LimitedGroup> {
  const files = await layout(root), name = PREFIX + randomUUID(), at = files.folders.map(f => path.join(f, name)), own = [...new Set(at)];
  const read = async ([folder, file]: [number, string]) => readFile(path.join(at[folder], file), 'utf8').catch(() => '');
  const count = (text: string, key: string) => Number(new RegExp(`^${key} (\\d+)`, 'm').exec(text)?.[1] ?? 0);
  const remove = async () => { for (const folder of own) await removeGroup(folder); };
  try {
    for (const folder of own) await mkdir(folder);
    for (const [folder, file, value, optional] of files.set) await writeFile(path.join(at[folder], file), value(limits)).catch(e => { if (!optional || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; });
  } catch (e) { await remove().catch(() => {}); throw e; }
  return {
    // The watchdog stays outside the group, so a recipe that uses all its processors cannot slow it.
    wrap: ({ file, args }) => ({ file: 'setpriv', args: ['--pdeathsig', 'KILL', '--', 'timeout', '--signal=KILL', String(runMs / 1000), '/bin/sh', '-ec', 'while [ "$1" != -- ]; do echo $$ > "$1"; shift; done; shift; exec "$@"', 'sh', ...own.map(f => path.join(f, 'cgroup.procs')), '--',
      'prlimit', `--cpu=${Math.ceil(limits.cpuMs / 1000)}`, '--', file, ...args] }),
    cpuMs: async () => files.cpu(await read(files.cpuFile)) || 0,
    stopped: async () => ({ memory: count(await read(files.memoryKills), 'oom_kill') > 0, tasks: count(await read(files.taskRefusals), 'max') > 0 }),
    empties: async () => {
      for (let i = 0; i < 100; i++) {
        if ((await Promise.all(own.map(f => readFile(path.join(f, 'cgroup.procs'), 'utf8')))).every(t => !t.trim())) return true;
        await new Promise(r => setTimeout(r, 20));
      }
      return false;
    },
    remove,
  };
}

const PROBES = ['memory', 'files', 'tasks', 'disk', 'output', 'cpu', 'deadline'] as const;
/**
 * Overruns each limit for real and reports the ones that did not hold. Empty:
 * every limit held. Takes about two seconds.
 */
export async function probeLimits(config: AgentConfig): Promise<string[]> {
  if (!config.recipeCgroup) return ['no control group configured'];
  if (config.recipeIsolation !== 'required') return ['recipes are not isolated'];
  try { await prepareGroups(config.recipeCgroup); } catch (e) { return [`control group: ${(e as Error).message}`]; }
  const probe = async (what: (typeof PROBES)[number]): Promise<string | null> => {
    const dir = path.join(config.scratchRoot, `limit-${randomUUID()}`);
    let group: LimitedGroup | null = null;
    try {
      await mkdir(path.join(dir, 'out'), { recursive: true, mode: 0o700 });
      await mkdir(path.join(dir, 'in'), { mode: 0o700 });
      await writeFile(path.join(dir, 'job.json'), '{}', { mode: 0o600 });
      // Files count as memory, so the one test that fills them has a small group and a large disk.
      group = await limitedGroup(config.recipeCgroup!, { memoryBytes: 200 * MiB, tasks: 40, processes: 40, cpuMs: 10_000, cpus: what === 'cpu' ? 0.2 : availableParallelism() }, what === 'cpu' || what === 'deadline' ? 1500 : 15_000);
      const began = performance.now();
      const { file, args } = group.wrap(recipeCommand(config, dir, [process.execPath, path.join(import.meta.dirname, 'limits-probe.mjs'), what], { bytes: (what === 'files' ? 400 : 8) * MiB, outputs: [{ name: 'copy', maxBytes: 1000 }] }));
      const code = await new Promise<number | null>((resolve, reject) => {
        const child = spawn(file, args, { cwd: dir, env: RECIPE_ENV(dir), stdio: 'ignore', timeout: 15_000, killSignal: 'SIGKILL' });
        child.on('error', reject); child.on('exit', resolve);
      });
      const took = performance.now() - began, spent = await group.cpuMs();
      const stopped = await group.stopped(), copied = await access(path.join(dir, 'out/copy')).then(() => true, () => false);
      // What a killed command leaves: GNU's `timeout` ends the same way, the one in Ubuntu 26.04 says 124.
      const ended = (code === null || code === 124) && took >= 1400;
      const held = { memory: stopped.memory, files: stopped.memory, tasks: stopped.tasks && code === 0, disk: code === SCRATCH_FULL, output: code === OUTPUT_TOO_LARGE && !copied,
        // Two busy processes would use twice the time that passed. Starting up is throttled too. It must run until the watchdog ends it: a probe that never started also uses little.
        cpu: ended && spent > 0 && spent < took * 0.5, deadline: ended && took < 5000 && await group.empties() }[what];
      return held ? null : `${what} limit did not hold (exit ${code})`;
    } catch (e) { return `${what} limit: ${(e as Error).message}`; }
    finally {
      await group?.remove().catch(() => {});
      await rm(dir, { recursive: true, force: true });
    }
  };
  return (await Promise.all(PROBES.map(probe))).filter(p => p !== null);
}
