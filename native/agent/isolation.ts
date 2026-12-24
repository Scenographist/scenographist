/**
 * Starts recipes without a network, privileges or sight of the agent's files
 * (#448), and measures that before the agent asks for work. A recipe needs no
 * network: the agent brings its inputs and takes its outputs.
 *
 * This is process isolation on a trusted kernel. It is not a VM boundary and
 * does not cover the agent itself, whose own traffic still needs the
 * hostname-restricted proxy. usage.ts limits memory, processes and processor time.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import type { AgentConfig } from './config';
import { evaluateBootPosture, type BootPosture, type PostureObservation } from './posture';

const here = import.meta.dirname;
const NAMESPACES = ['--user', '--map-root-user', '--mount', '--net', '--ipc', '--pid', '--fork', '--kill-child'];
type Places = Pick<AgentConfig, 'scratchRoot' | 'stateFile' | 'identityFile' | 'recipeIsolation'>;

/** The program and arguments that run `command` in `dir`, isolated when the config asks for it. */
export function recipeCommand(config: Places, dir: string, command: [string, ...string[]]): { file: string; args: string[] } {
  if (config.recipeIsolation !== 'required') return { file: command[0], args: command.slice(1) };
  const hidden = [...new Set([path.dirname(config.stateFile), path.dirname(config.identityFile)])];
  // If the agent is killed outright, the kernel ends the recipe and everything it started.
  return { file: 'setpriv', args: ['--pdeathsig', 'KILL', '--', 'unshare', ...NAMESPACES, path.join(here, 'isolate.sh'), dir, config.scratchRoot, ...hidden, '--', ...command] };
}
export const RECIPE_ENV = (dir: string) => ({ PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir });

export interface IsolationReport {
  isolated: boolean;
  /** Names of the checks that failed or could not run. */
  failures: string[];
  /** For a cloud node, which also needs the proxy checks this cannot make. */
  posture: BootPosture;
}
interface Seen { status: string; connect: Record<'metadataIpv4' | 'metadataIpv6' | 'unrelated' | 'hostLoopback', PostureObservation>; readable: string[]; writable: string[] }

/** Runs a probe exactly as a recipe would run and reports what it could reach, read and write. */
export async function probeIsolation(config: Places): Promise<IsolationReport> {
  const dir = path.join(config.scratchRoot, `probe-${randomUUID()}`), other = path.join(config.scratchRoot, `other-${randomUUID()}`);
  const secret = path.join(path.dirname(config.identityFile), `.probe-${randomUUID()}`);
  // Something the agent can reach and the recipe must not: proof that the check itself works.
  const server = createServer(socket => socket.destroy());
  let seen: Seen | null = null, reason = 'probe';
  try {
    await Promise.all([dir, other, path.dirname(secret), path.dirname(config.stateFile)].map(d => mkdir(d, { recursive: true, mode: 0o700 })));
    await Promise.all([writeFile(secret, 'probe', { mode: 0o600 }), writeFile(path.join(other, 'input'), 'probe')]);
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const port = String((server.address() as AddressInfo).port);
    const { file, args } = recipeCommand(config, dir, [process.execPath, path.join(here, 'isolation-probe.mjs'), port, secret, path.join(other, 'input'), here, config.scratchRoot]);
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
    await Promise.all([dir, other, secret].map(p => rm(p, { recursive: true, force: true }).catch(() => {})));
  }
  const direct = seen?.connect.unrelated ?? 'unavailable';
  const posture = evaluateBootPosture(seen?.status ?? null, seen ? {
    metadataIpv4: seen.connect.metadataIpv4, metadataIpv6: seen.connect.metadataIpv6,
    // With no network at all, these three are the same observation.
    unrelatedDirect: direct, controlDirect: direct, bucketDirect: direct,
  } : {}, seen ? 'recipe-namespace' : 'unavailable');
  if (!seen) return { isolated: false, failures: [reason], posture };
  const failures = posture.failures.filter(name => !name.endsWith('ThroughProxy'));
  if (seen.connect.hostLoopback !== 'blocked') failures.push('hostLoopback');
  failures.push(...seen.readable.map(p => `readable:${p === secret ? 'agent-files' : 'other-attempts'}`), ...seen.writable.map(() => 'writable-outside-attempt'));
  return { isolated: failures.length === 0, failures: [...new Set(failures)], posture };
}
