/**
 * What a running recipe uses, and the limits it must stay under (#448).
 *
 * Without `recipeCgroup` this is all there is. limits.ts holds the limits the
 * kernel enforces.
 *
 * Samples /proc for the recipe and everything it started. This is a check
 * several times a second, not a kernel limit: a recipe can pass a limit for one
 * sample. Without isolation a process can also leave the tree; inside it, none can.
 */
import { readdir, readFile } from 'node:fs/promises';
import { availableParallelism, totalmem } from 'node:os';

export interface RecipeLimits {
  /** Resident memory of all processes together. Memory they share counts more than once. */
  memoryBytes: number;
  processes: number;
  /** Processes and their threads together. Only the kernel checks this one, and only with `recipeCgroup`. */
  tasks: number;
  /** Processor time of all processes together. */
  cpuMs: number;
  /** Processors all processes together may use at once. Only the kernel holds this one, and only with `recipeCgroup`. */
  cpus: number;
}
export type Usage = Omit<RecipeLimits, 'tasks' | 'cpus'>;

export const recipeLimits = (configured: Partial<RecipeLimits> | undefined, slots: number, wallClockMs: number): RecipeLimits => ({
  memoryBytes: Math.floor(totalmem() * 0.75 / slots), processes: 64, tasks: 512, cpuMs: wallClockMs * availableParallelism(), cpus: Math.max(1, Math.floor(availableParallelism() / slots)), ...configured,
});

/** Null where there is no /proc, or when the recipe has ended. */
export async function treeUsage(root: number): Promise<Usage | null> {
  const seen = new Map<number, { parent: number; memoryBytes: number; cpuMs: number }>();
  await Promise.all((await readdir('/proc').catch(() => [])).filter(name => /^\d+$/.test(name)).map(async name => {
    try {
      const [stat, status] = await Promise.all([readFile(`/proc/${name}/stat`, 'utf8'), readFile(`/proc/${name}/status`, 'utf8')]);
      // The name in brackets can hold spaces, so count fields after it: state, parent, … user, system, and the same two of ended children.
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ').map(Number);
      seen.set(Number(name), { parent: fields[1], cpuMs: (fields[11] + fields[12] + fields[13] + fields[14]) * 10, memoryBytes: Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) * 1024 });
    } catch { /* It ended while being read. */ }
  }));
  const children = new Map<number, number[]>();
  for (const [pid, { parent }] of seen) children.set(parent, [...(children.get(parent) ?? []), pid]);
  const total: Usage = { memoryBytes: 0, processes: 0, cpuMs: 0 };
  const visit = (pid: number) => {
    const p = seen.get(pid);
    if (!p) return;
    total.processes += 1; total.memoryBytes += p.memoryBytes; total.cpuMs += p.cpuMs;
    for (const child of children.get(pid) ?? []) visit(child);
  };
  visit(root);
  return total.processes ? total : null;
}

/** The first limit passed, and what to report. */
export function overLimit(used: Usage, limit: RecipeLimits): { kind: 'memory' | 'processes' | 'cpu'; message: string } | null {
  if (used.memoryBytes > limit.memoryBytes) return { kind: 'memory', message: `Memory use ${used.memoryBytes} bytes exceeds ${limit.memoryBytes}` };
  if (used.processes > limit.processes) return { kind: 'processes', message: `${used.processes} processes exceed ${limit.processes}` };
  if (used.cpuMs > limit.cpuMs) return { kind: 'cpu', message: `Processor time ${used.cpuMs} ms exceeds ${limit.cpuMs}` };
  return null;
}
