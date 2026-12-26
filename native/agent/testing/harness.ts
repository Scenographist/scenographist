/** Test harness: a temp install of config, mock control plane and enrolled agent. */
import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Agent, type AgentOptions } from '../agent';
import type { AgentConfig } from '../config';
import { createLogger } from '../log';
import type { Probes } from '../capabilities';
import type { Assignment } from '../protocol';
import { MockControlPlane } from './mock-control-plane';

/** Whether this kernel allows what isolate.sh needs. Asked directly: judging by the agent's own probe would make broken isolation look like a machine that has none. */
export const ISOLATES = ['unshare', '--user', '--map-root-user', '--mount', '--net', '--ipc', '--pid', '--fork', 'sh', '-c',
  'mount --make-rprivate / && mount -t proc proc /proc && mount -t tmpfs tmpfs /tmp && unshare --user --map-user=65534 --map-group=65534 true'];
export const kernelIsolates = () => {
  try { execFileSync(ISOLATES[0], ISOLATES.slice(1), { stdio: 'ignore' }); return true; } catch { return false; }
};

export const fakeProbes: Probes = {
  gpus: async () => ({ state: 'available', value: [{ model: 'Synthetic GPU', driver: '000.00', memoryBytes: 8 * 1024 ** 3 }] }),
  runtimes: async () => ({ state: 'available', value: [{ name: 'node', version: process.versions.node }] }),
  digest: async () => ({ state: 'available', value: 'sha256:fixture' }),
};

export async function tempConfig(overrides: Partial<AgentConfig> = {}): Promise<AgentConfig> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'scn-agent-'));
  return {
    mode: 'dedicated', serviceUrl: 'https://control.example.test', environment: 'staging', pool: 'owned-gpu', slots: 2,
    scratchRoot: path.join(root, 'scratch'), stateFile: path.join(root, 'state', 'restart.json'), identityFile: path.join(root, 'state', 'identity.json'),
    limits: { wallClockMs: 20_000, scratchBytes: 64 * 1024 * 1024, inputBytes: 16 * 1024 * 1024 },
    backoff: { initialMs: 10, maxMs: 80 }, ...overrides,
  };
}

export async function enrolledAgent(options: { config?: AgentConfig; mock?: MockControlPlane; agent?: Partial<AgentOptions> } = {}) {
  const config = options.config ?? await tempConfig(), mock = options.mock ?? new MockControlPlane(), lines: string[] = [];
  let agent!: Agent;
  agent = new Agent({ config, control: mock, probes: fakeProbes, log: createLogger(l => lines.push(l), () => agent.secrets()), renewEveryMs: 100, retryMs: 5, ...options.agent });
  await agent.start(mock.issueCode(config.environment, config.pool));
  return { agent, mock, config, lines };
}

export function copyJob(mock: MockControlPlane, jobId: string, bytes: Uint8Array, params: Record<string, unknown> = {}, limits: Partial<Assignment['limits']> = {}): Omit<Assignment, 'attemptId' | 'leaseExpiresAt'> {
  const source = mock.addBlob('source', bytes);
  return {
    jobId, recipe: { id: 'fixture.copy', version: '1' }, inputs: [source], params,
    outputs: [{ name: 'copy', maxBytes: bytes.length + 1024, mediaType: 'application/octet-stream' }],
    limits: { wallClockMs: 15_000, scratchBytes: 32 * 1024 * 1024, inputBytes: 8 * 1024 * 1024, ...limits },
  };
}

export const waitFor = async (check: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('waitFor timed out'); await new Promise(r => setTimeout(r, 10)); }
};
