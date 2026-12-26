/**
 * What losing a node costs (#450): kills an agent at stated points of a job and
 * measures the recipe time lost and the time until another node runs it again.
 *
 *   node --import tsx native/agent/testing/interruption-record.ts
 *
 * Real processes and the real Worker in local emulation on one machine; the
 * work is a waiting CPU fixture. It says nothing about a GPU, a rented node or
 * how long a new machine takes to start. Takes about three minutes.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fleetAssignmentSchema, sha256Hex } from '../../../shared/fleet';
import { SERVICE, startFleetService } from './fleet-service';
import { tempConfig, waitFor } from './harness';

const STEPS = 4, STEP_MS = 1000, POINTS = ['inputs-verified', 'half', 'outputs-written', 'uploaded'] as const;
const fleet = await startFleetService(), events: { step: string; at: number }[] = [], source = Buffer.from('{}');
/** Forwards to the service and notes when each step was reported. */
const relay = createServer((request, response) => void (async () => {
  const body: Buffer[] = [];
  for await (const chunk of request) body.push(chunk as Buffer);
  const answer = await fetch(fleet.address + request.url, { method: request.method, ...(body.length ? { body: Buffer.concat(body) } : {}),
    headers: Object.fromEntries(['authorization', 'content-type', 'x-content-sha256'].flatMap(name => (request.headers[name] ? [[name, String(request.headers[name])]] : []))) });
  if (request.url!.endsWith('/progress') && answer.ok) events.push({ step: JSON.parse(Buffer.concat(body).toString()).checkpoint, at: Date.now() });
  response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/octet-stream' }).end(Buffer.from(await answer.arrayBuffer()));
})().catch(() => response.destroy()));
await new Promise<void>(done => relay.listen(0, '127.0.0.1', done));
const address = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;

async function node() {
  const config = await tempConfig({ environment: 'test', pool: 'local', slots: 1, serviceUrl: SERVICE, backoff: { initialMs: 100, maxMs: 1000 } });
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(import.meta.dirname, 'agent-process.ts')], { cwd: path.join(import.meta.dirname, '../../..'), stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, FLEET_TEST: JSON.stringify({ config, address, code: await fleet.grant() }) } });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  await waitFor(() => log.includes('agent started'), 30_000);
  return { reached: (text: string) => log.includes(text), kill: () => new Promise<void>(done => { child.once('exit', () => done()); child.kill('SIGKILL'); }) };
}

const rows = [];
try {
  for (const point of POINTS) {
    events.length = 0;
    const jobId = `cut-${point}`, first = await node();
    const admitted = await fleet.admit(jobId, fleetAssignmentSchema.parse({ schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe: { id: 'fixture.copy', version: '1' }, params: { steps: STEPS, stepMs: STEP_MS },
      inputs: [{ name: 'source', kind: 'scene-package', bytes: source.length, sha256: await sha256Hex(source) }], outputs: [{ name: 'copy', maxBytes: 1024, mediaType: 'application/json' }],
      limits: { wallClockMs: 15_000, scratchBytes: 32 * 1024 * 1024, inputBytes: 1024 } }), { source });
    if (!admitted.ok) throw new Error(await admitted.text());
    const at = (step: string, from = 0) => events.find(e => e.step === step && e.at > from)?.at;
    await waitFor(() => (point === 'half' ? first.reached(`"at":"${STEPS / 2 + 1}/${STEPS}"`) : at(point) !== undefined), 30_000);
    const cut = Date.now();
    await first.kill();
    const started = at('running') ?? cut, ended = at('outputs-written') ?? cut, second = await node();
    await waitFor(() => at('running', cut) !== undefined, 90_000);
    const resumed = at('running', cut)!;
    for (const end = Date.now() + 30_000; (await fleet.attempts(jobId)).at(-1)?.outcome !== 'succeeded'; await new Promise(r => setTimeout(r, 100)))
      if (Date.now() > end) throw new Error(`${jobId} did not finish`);
    await second.kill();
    rows.push({ cutAt: point, recipeMsLost: ended - started, msUntilRunningAgain: resumed - cut, attempts: (await fleet.attempts(jobId)).map(a => a.outcome) });
  }
  console.log(JSON.stringify({ measuredAt: new Date().toISOString(), evidence: 'cpu fixture, local emulation', node: process.versions.node, processors: availableParallelism(), recipe: `${STEPS} steps of ${STEP_MS} ms`, rows }, null, 2));
} finally { relay.close(); relay.closeAllConnections(); await fleet.stop(); }
