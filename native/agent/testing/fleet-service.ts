/**
 * The real Worker in local emulation, on a throwaway database and bucket, and
 * agents that reach it through their own HTTP client. No Cloudflare account.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stringify } from 'smol-toml';
import { unstable_dev } from 'wrangler';
import type { FleetDeviceClass, FleetAction, FleetAssignment, FleetAttemptLog, FleetReceipt } from '../../../shared/fleet';
import { Agent, type AgentOptions } from '../agent';
import { installedDigest } from '../capabilities';
import type { AgentConfig } from '../config';
import { HttpControlPlane } from '../http-client';
import { createLogger } from '../log';
import { fakeProbes, tempConfig } from './harness';

export const SERVICE = 'https://control.example.test';
const root = path.resolve(import.meta.dirname, '../../..'), entry = path.join(root, 'worker/test/fixtures/fleet-worker.ts');
/** Runs for each agent request; may answer in place of the service, change the request or break the connection. */
export type Intercept = (path: string, send: (init?: RequestInit) => Promise<Response>, init: RequestInit) => Promise<Response>;
export interface AttemptRow { id: string; number: number; outcome: string | null; failure: string | null; nodeId: string; slotId: string; ms: number | null; status: string; requestId: string }
export type FleetService = Awaited<ReturnType<typeof startFleetService>>;

/** Statements of the migrations the fleet needs. A trigger body holds its own semicolons. */
async function migrations() {
  const folder = path.join(root, 'migrations'), read = async (f: string) => (await readFile(path.join(folder, f), 'utf8')).replace(/^\s*--.*$/gm, '');
  const audit = await read('0013_admin.sql'), files = (await readdir(folder)).filter(f => /fleet/.test(f)).sort();
  const texts = [audit.slice(audit.indexOf('CREATE TABLE admin_audit'), audit.indexOf('CREATE TABLE request_rollups')), ...await Promise.all(files.map(read))];
  return texts.flatMap(sql => (sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) ?? []).map(s => s.trim()).filter(Boolean));
}

/** `approved` is the bundle digest the service accepts; without it, this checkout's own. */
export async function startFleetService(approved?: string) {
  const runtime = approved ? { state: 'available' as const, value: `sha256:${approved}` } : await installedDigest();
  assert.ok(runtime.state === 'available');
  const runtimeSha256 = runtime.value.replace('sha256:', '');
  const directory = await mkdtemp(path.join(tmpdir(), 'scn-fleet-service-')), config = path.join(directory, 'wrangler.toml');
  await writeFile(config, stringify({
    name: 'scenographist-fleet-fixture', main: entry, send_metrics: false,
    compatibility_date: '2026-08-01', compatibility_flags: ['nodejs_compat'], vars: { ENVIRONMENT: 'test', SESSION_SECRET: 'fixture-only' },
    alias: { '@shared': path.join(root, 'shared') },
    d1_databases: [{ binding: 'DB', database_name: 'fleet', database_id: '00000000-0000-0000-0000-000000000000' }],
    r2_buckets: [{ binding: 'BUCKET', bucket_name: 'fleet' }],
  }));
  const worker = await unstable_dev(entry, {
    config, ip: '127.0.0.1', port: 0, inspectorPort: 0, local: true, persistTo: path.join(directory, 'state'), logLevel: 'error',
    experimental: { forceLocal: true, disableDevRegistry: true, disableExperimentalWarning: true },
  });
  const step = async (name: string, args: unknown) => {
    const res = await worker.fetch(`/fixture/${name}`, { method: 'POST', body: JSON.stringify(args) });
    return new Response(await res.arrayBuffer(), { status: res.status });
  };
  const address = `http://${worker.address}:${worker.port}`;
  const service = {
    runtimeSha256, address, intercept: null as Intercept | null, seen: [] as string[],
    /** The agent only speaks https to its configured origin; this carries those requests to the local Worker. */
    wire: async (url: string, init: RequestInit): Promise<Response> => {
      const target = new URL(url);
      assert.equal(target.origin, SERVICE);
      service.seen.push(`${init.method} ${target.pathname}`);
      const send = (changed = init) => fetch(`${address}${target.pathname}`, changed);
      return service.intercept ? service.intercept(target.pathname, send, init) : send();
    },
    sql: async (...statements: string[]) => assert.equal((await step('setup', { statements })).status, 200),
    /** A code for a node with the harness's synthetic GPU, or the kind of device given. */
    grant: async (deviceClass: FleetDeviceClass = 'gpu-simulated') => { const code = randomBytes(32).toString('base64url'); await step('grant', { code, deviceClass }); return code; },
    /** An enrolled agent, or the same node again when given its earlier config. */
    agent: async (options: Partial<AgentOptions> = {}, existing?: AgentConfig, deviceClass?: FleetDeviceClass) => {
      const config = existing ?? await tempConfig({ environment: 'test', pool: 'local', slots: 1, serviceUrl: SERVICE }), lines: string[] = [];
      let agent!: Agent;
      agent = new Agent({ config, control: new HttpControlPlane(SERVICE, service.wire), probes: { ...fakeProbes, digest: async () => runtime }, sleep: async () => {}, retryMs: 5,
        log: createLogger(l => lines.push(l), () => agent.secrets()), ...options });
      await agent.start(existing ? undefined : await service.grant(deviceClass));
      return { agent, config, lines };
    },
    admit: async (jobId: string, assignment: FleetAssignment, files: Record<string, Uint8Array> = {}, { tenant = 'tenant-a', maxAttempts = 2 } = {}) =>
      step('admit', { tenant, files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, Buffer.from(bytes).toString('base64')])),
        job: { id: jobId, pool: 'local', requestId: `request-${jobId}`, runtimeSha256, minimumVram: 0, maxAttempts, assignment } }),
    open: (jobId: string, name: string, tenant = 'tenant-a') => step('open', { tenant, jobId, name }),
    attempts: async (jobId: string) => await (await step('attempts', { jobId })).json() as AttemptRow[],
    operate: (action: FleetAction, target: string) => step('operate', { operationId: randomBytes(16).toString('hex'), action, target, reason: 'Failure test' }),
    receipt: async (attemptId: string) => await (await step('receipt', { attemptId })).json() as { receipt: FleetReceipt; publicKey: string; signature: string } | null,
    /** Every attempt of one request with its files and its log, found by ID. */
    trace: async (requestId: string, tenant = 'tenant-a') => await (await step('trace', { tenant, requestId })).json() as { jobId: string; attemptId: string; nodeId: string; outcome: string; transfers: { name: string }[]; log: { requestId: string; attemptId: string; nodeId: string; received: boolean } & FleetAttemptLog }[],
    logs: async (tenant: string) => await (await step('logs', { tenant })).json() as { attempts: number; ended: number; logs: number; bytes: number; largest: number; endedWithoutLog: number; logsWithoutAttempt: number },
    jobs: async () => await (await step('jobs', {})).json() as { id: string; tenant: string; status: string; attempts: number; succeeded: number; expired: number }[],
    /** Starts counting storage and database calls, or reads the counts. */
    measure: async () => await (await step('measure', {})).json() as Record<string, number>,
    deadLetters: async () => await (await step('dead', {})).json() as { jobId: string; attempts: { outcome: string; failure: string | null; lastStep: string | null }[] }[],
    stop: async () => { await worker.stop(); await rm(directory, { recursive: true, force: true }); },
  };
  const quota = (tenant: string, cap: number) => `INSERT INTO fleet_fixture_quotas (environment,tenant_id,pending_cap,compute_cap_ms) VALUES ('test','${tenant}',5,${cap})`;
  await service.sql(...await migrations(), `INSERT INTO fleet_releases VALUES ('test','${runtimeSha256}','approved')`, "INSERT INTO fleet_pools VALUES ('test','local','studio',1)",
    quota('tenant-a', 86_400_000), quota('tenant-b', 86_400_000), quota('tenant-small', 400_000));
  return service;
}
