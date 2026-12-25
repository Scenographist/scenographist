/** A control group for one test file. Needs root, as systemd has when it delegates one to a real agent. */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { rmdir } from 'node:fs/promises';
import path from 'node:path';
import { prepareGroups } from '../limits';

const MOUNT = '/sys/fs/cgroup';
export const cgroupVersion = existsSync(path.join(MOUNT, 'cgroup.controllers')) ? 2 : existsSync(path.join(MOUNT, 'memory')) ? 1 : null;

/** Null where this machine does not let the test make one. */
export async function testCgroup(): Promise<{ root: string; folders: string[]; remove(): Promise<void> } | null> {
  if (process.getuid?.() !== 0 || !cgroupVersion) return null;
  const root = path.join(MOUNT, `scn-test-${randomUUID()}`);
  const folders = cgroupVersion === 2 ? [root] : [...new Set(['memory', 'pids', 'cpuacct', 'cpu'].map(c => path.join(realpathSync(path.join(MOUNT, c)), path.basename(root))))];
  try {
    if (cgroupVersion === 2) {
      const file = path.join(MOUNT, 'cgroup.subtree_control');
      if (!['memory', 'pids', 'cpu'].every(c => readFileSync(file, 'utf8').split(/\s+/).includes(c))) writeFileSync(file, '+memory +pids +cpu');
    }
    await prepareGroups(root);
  } catch { return null; }
  return { root, folders, remove: async () => { for (const folder of folders) await rmdir(folder).catch(() => {}); } };
}
