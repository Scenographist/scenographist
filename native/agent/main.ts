/**
 * Scenographist node agent, versioned entry point (#388).
 *
 *   node --import tsx native/agent/main.ts --version
 *   node --import tsx native/agent/main.ts --config /etc/scenographist/agent.json --check
 *   node --import tsx native/agent/main.ts --config … --probe
 *   SCENOGRAPHIST_ENROLLMENT_CODE=… node --import tsx native/agent/main.ts --config … --run
 *
 * The agent needs no third-party compute credentials and opens no listening
 * port. The enrollment code is read from the environment (never argv, which
 * other users can list) and only on first start.
 */
import { readFile } from 'node:fs/promises';
import { Agent } from './agent';
import { probeCapabilities, defaultProbes } from './capabilities';
import { AGENT_VERSION, validateConfig } from './config';
import { HttpControlPlane } from './http-client';
import { probeIsolation } from './isolation';
import { probeLimits } from './limits';
import { createLogger } from './log';
import { PROTOCOL_SOURCE } from './protocol';
import { inspectCloudBoot } from './posture';

export async function main(argv: string[], env: Record<string, string | undefined>, out: (line: string) => void): Promise<number> {
  const flag = (name: string) => argv.includes(name);
  const option = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  if (flag('--version')) { out(JSON.stringify({ agent: 'scenographist-node-agent', version: AGENT_VERSION, protocol: PROTOCOL_SOURCE })); return 0; }
  const file = option('--config');
  if (!file) { out('usage: main.ts --config <file> (--check | --probe | --run) | --version'); return 2; }
  let raw: unknown;
  try { raw = JSON.parse(await readFile(file, 'utf8')); } catch (e) { out(JSON.stringify({ ok: false, errors: [`Cannot read config: ${(e as Error).message}`] })); return 2; }
  const checked = validateConfig(raw);
  if (!checked.ok) { out(JSON.stringify(checked)); return 2; }
  const config = checked.config;
  if (flag('--check')) { out(JSON.stringify({ ok: true, mode: config.mode, slots: config.slots, environment: config.environment, pool: config.pool })); return 0; }
  if (flag('--probe')) { 
    const capabilities = await probeCapabilities(config, defaultProbes);
    if (!config.recipeIsolation) { out(JSON.stringify(capabilities)); return 0; }
    const { isolated, failures } = await probeIsolation(config);
    const unlimited = isolated && config.recipeCgroup ? await probeLimits(config) : null;
    out(JSON.stringify({ ...capabilities, isolation: { isolated, failures }, limits: unlimited ? { enforced: !unlimited.length, failures: unlimited } : { enforced: false, failures: ['not configured'] } }));
    return isolated && !unlimited?.length ? 0 : 1;
  }
  if (flag('--run')) {
    if (config.host?.class === 'cloud-ephemeral') {
      const posture = await inspectCloudBoot(config.recipeIsolation ? () => probeIsolation(config) : undefined, config.recipeCgroup ? () => probeLimits(config) : undefined);
      if (posture.state !== 'ready') {
        out(JSON.stringify({ error: 'Cloud node boot posture refused', posture }));
        return 1;
      }
    }

    let agent: Agent | null = null;
    const log = createLogger(out, () => agent?.secrets() ?? []);
    agent = new Agent({ config, control: new HttpControlPlane(config.serviceUrl), log });
    const code = env.SCENOGRAPHIST_ENROLLMENT_CODE;
    process.once('SIGTERM', () => agent!.shutdown());
    process.once('SIGINT', () => agent!.shutdown());
    try { await agent.start(code); await agent.run(); }
    catch (e) { log('error', 'agent exited', { error: (e as Error).message }); return 1; }
    return agent.stopped ? 1 : 0;
  }
  out('usage: main.ts --config <file> (--check | --probe | --run) | --version');
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main(process.argv.slice(2), process.env, line => process.stdout.write(`${line}\n`));
