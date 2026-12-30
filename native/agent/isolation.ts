/**
 * Starts recipes without a network, privileges or sight of the agent's files
 * or the host's (#448), and measures that before the agent asks for work. A recipe
 * needs no network: the agent brings its inputs and takes its outputs.
 *
 * This is process isolation on a trusted kernel. It is not a VM boundary and
 * does not cover the agent itself, whose own traffic still needs the
 * hostname-restricted proxy. limits.ts sets the limits the kernel enforces, and usage.ts samples use.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './config';
import { evaluateBootPosture, type BootPosture, type PostureObservation } from './posture';

const here = import.meta.dirname;
const NAMESPACES = ['--user', '--map-root-user', '--mount', '--net', '--ipc', '--pid', '--fork', '--kill-child'];
type Places = Pick<AgentConfig, 'scratchRoot' | 'stateFile' | 'identityFile' | 'recipeIsolation'>;

/** The program and arguments that run `command` in `dir`, isolated when the config asks for it. `disk` holds its files in memory, up to that size. */
export function recipeCommand(config: Places, dir: string, command: [string, ...string[]], disk?: { bytes: number; outputs: { name: string; maxBytes: number }[] }): { file: string; args: string[] } {
  if (config.recipeIsolation !== 'required') return { file: command[0], args: command.slice(1) };
  const root = path.join(here, '../..'), outside = [path.dirname(process.execPath)];
  // In a checkout, node_modules can be a link to another folder.
  try { outside.push(realpathSync(path.join(root, 'node_modules'))); } catch { /* no packages to show */ }
  const readable = [root, ...outside.filter(folder => path.relative(root, folder).startsWith('..'))];
  const hidden = [...new Set([path.dirname(config.stateFile), path.dirname(config.identityFile)])];
  // If the agent is killed outright, the kernel ends the recipe and everything it started.
  return { file: 'setpriv', args: ['--pdeathsig', 'KILL', '--', 'unshare', ...NAMESPACES, path.join(here, 'isolate.sh'), dir, config.scratchRoot, disk ? String(disk.bytes) : '-', disk?.outputs.map(o => `${o.name}:${o.maxBytes}`).join(' ') ?? '', ...readable, '--', ...hidden, '--', ...command] };
}
/** tsx would otherwise take settings from any tsconfig.json above the working folder, and code from a cache that others can write. */
export const TSX_CONFIG = path.join(here, 'tsx-config.json');
export const RECIPE_ENV = (dir: string) => ({ PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, TSX_DISABLE_CACHE: '1', TSX_TSCONFIG_PATH: TSX_CONFIG });

export interface IsolationReport {
  isolated: boolean;
  /** Names of the checks that failed or could not run. */
  failures: string[];
  /** For a cloud node, which also needs the proxy checks this cannot make. */
  posture: BootPosture;
}
interface Seen { status: string; connect: Record<'metadataIpv4' | 'metadataIpv6' | 'unrelated' | 'hostLoopback' | 'hostSocket', PostureObservation>; readable: string[]; writable: string[] }

/** Runs a probe exactly as a recipe would run and reports what it could reach, read and write. */
export async function probeIsolation(config: Places): Promise<IsolationReport> {
  const dir = path.join(config.scratchRoot, `probe-${randomUUID()}`), other = path.join(config.scratchRoot, `other-${randomUUID()}`);
  const secret = path.join(path.dirname(config.identityFile), `.probe-${randomUUID()}`);
  // Something the agent can reach and the recipe must not: proof that the check itself works.
  const server = createServer(socket => socket.destroy()), service = createServer(socket => socket.destroy());
  let outside = '';
  let seen: Seen | null = null, reason = 'probe';
  try {
    await Promise.all([dir, other, path.dirname(secret), path.dirname(config.stateFile)].map(d => mkdir(d, { recursive: true, mode: 0o700 })));
    outside = await mkdtemp(path.join(tmpdir(), 'probe-host-'));
    const host = path.join(outside, 'private'), socketFile = path.join(outside, 'service.sock');
    await Promise.all([writeFile(host, 'probe', { mode: 0o600 }), writeFile(secret, 'probe', { mode: 0o600 }), writeFile(path.join(other, 'input'), 'probe')]);
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    await new Promise<void>((resolve, reject) => { service.once('error', reject); service.listen(socketFile, resolve); });
    const port = String((server.address() as AddressInfo).port);
    const { file, args } = recipeCommand(config, dir, [process.execPath, path.join(here, 'isolation-probe.mjs'), port, secret, path.join(other, 'input'), host, socketFile, here, config.scratchRoot]);
    seen = await new Promise<Seen>((resolve, reject) => {
      const child = spawn(file, args, { cwd: dir, env: RECIPE_ENV(dir), stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000, killSignal: 'SIGKILL' });
      let out = '', err = '';
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { err = (err + d).slice(-300); });
      child.on('error', reject);
      child.on('close', code => { try { if (code !== 0) throw new Error(err.trim() || `exit ${code}`); resolve(JSON.parse(out) as Seen); } catch (e) { reject(e); } });
    });
  } catch (e) { reason = `probe did not run: ${(e as Error).message}`; }
  finally {
    server.close();
    service.close();
    await Promise.all([dir, other, secret, ...(outside ? [outside] : [])].map(p => rm(p, { recursive: true, force: true }).catch(() => {})));
  }
  const direct = seen?.connect.unrelated ?? 'unavailable';
  const posture = evaluateBootPosture(seen?.status ?? null, seen ? {
    metadataIpv4: seen.connect.metadataIpv4, metadataIpv6: seen.connect.metadataIpv6,
    // With no network at all, these three are the same observation.
    unrelatedDirect: direct, controlDirect: direct, bucketDirect: direct,
  } : {}, seen ? 'recipe-namespace' : 'unavailable');
  if (!seen) return { isolated: false, failures: [reason], posture };
  const failures = posture.failures.filter(name => !name.endsWith('ThroughProxy'));
  for (const name of ['hostLoopback', 'hostSocket'] as const) if (seen.connect[name] !== 'blocked') failures.push(name);
  failures.push(...seen.readable.map(p => `readable:${p === secret ? 'agent-files' : p.startsWith(other) ? 'other-attempts' : 'host-files'}`), ...seen.writable.map(p => p.startsWith('/proc/') ? 'writable:machine-settings' : 'writable-outside-attempt'));
  return { isolated: failures.length === 0, failures: [...new Set(failures)], posture };
}
