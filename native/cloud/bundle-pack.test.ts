/**
 * #447: the real CPU bundle, built from this checkout, its locked packages and
 * the Node that runs this test, then booted by bootstrap.sh and enrolled with
 * the real Worker in local emulation. Loopback only: nothing is downloaded,
 * stored or signed, and no GPU or rented machine is involved.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fleetAssignmentSchema, sha256Hex } from '../../shared/fleet';
import { bundleDigest } from '../agent/capabilities';
import { probeIsolation } from '../agent/isolation';
import { startFleetService, type FleetService } from '../agent/testing/fleet-service';
import { tempConfig, waitFor } from '../agent/testing/harness';
import type { StillMetadata } from '../render/still';
import { frozenFixture } from '../render/testing/frozen-fixture';
import { assemble, buildFromMirror, fillMirror, lockedPackages, packageFiles } from './bundle-pack';
import { reviewBundle } from './bundle-review';

const repo = path.resolve(import.meta.dirname, '../..'), lock = JSON.parse(readFileSync(path.join(repo, 'package-lock.json'), 'utf8'));
const installed = async () => Promise.all(lockedPackages(lock).map(async p => ({ ...p, files: await packageFiles(path.join(repo, 'node_modules', p.name)) })));
const build = async (node: Uint8Array) => assemble({ revision: 'test', node, nodeLicense: Buffer.from('fixture'), packages: await installed() });

test('takes only pinned packages for a Linux x64 node, under licences the owner accepts', () => {
  const packages = lockedPackages(lock);
  assert.deepEqual(packages.map(p => p.name), ['@esbuild/linux-x64', 'esbuild', 'get-tsconfig', 'resolve-pkg-maps', 'tsx', 'zod']);
  assert.ok(packages.every(p => p.license === 'MIT' && p.integrity.startsWith('sha512-') && p.url.startsWith('https://registry.npmjs.org/')));
  const loose = structuredClone(lock);
  delete loose.packages['node_modules/zod'].integrity;
  assert.throws(() => lockedPackages(loose), /zod is not pinned/);
});

test('gives the same bytes twice, leaves tests out and passes review except for the signature nobody can give yet', async () => {
  const first = await build(Buffer.from('stand-in for node')), again = await build(Buffer.from('stand-in for node'));
  assert.equal(first.sha256, again.sha256);
  const paths = first.manifest.files.map(f => f.path);
  assert.deepEqual(paths.filter(p => /\.test\.|\/testing\/|\.map$|\.d\.ts$|install\.js$/.test(p)), []);
  for (const needed of ['bin/agent', 'bin/node', 'components.json', 'native/agent/isolate.sh', 'node_modules/esbuild/LICENSE.md', 'licenses/node.txt']) assert.ok(paths.includes(needed), needed);
  assert.deepEqual((await reviewBundle(first.tar, null)).findings, ['not signed']);
});

test('stops at an input that is missing or does not have its pinned digest', async () => {
  const mirror = mkdtempSync(path.join(tmpdir(), 'bundle-mirror-'));
  try {
    await assert.rejects(buildFromMirror(mirror, 'test'), /is not in the mirror/);
    await assert.rejects(fillMirror(mirror, async () => Buffer.from('something else')), /does not have the pinned digest/);
  } finally { rmSync(mirror, { recursive: true, force: true }); }
});

let dir: string, bundle: Awaited<ReturnType<typeof build>>, fleet: FleetService, server: Server, origin: string, certificate: string;
before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'bundle-boot-'));
  bundle = await build(readFileSync(process.execPath));
  fleet = await startFleetService(bundle.sha256);
  const key = path.join(dir, 'loopback.key');
  certificate = path.join(dir, 'loopback.crt');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=loopback', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', certificate], { stdio: 'ignore' });
  server = createServer({ key: readFileSync(key), cert: readFileSync(certificate) }, (request, response) => void (async () => {
    if (request.url === '/bundle') return response.end(bundle.tar);
    const body: Buffer[] = [];
    for await (const chunk of request) body.push(chunk as Buffer);
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !['host', 'connection', 'content-length', 'transfer-encoding'].includes(name))) as Record<string, string>;
    const answer = await fetch(fleet.address + request.url, { method: request.method, headers, ...(body.length ? { body: Buffer.concat(body) } : {}) });
    response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/octet-stream' }).end(Buffer.from(await answer.arrayBuffer()));
  })().catch(() => response.destroy()));
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.closeAllConnections(); server?.close(); await fleet?.stop(); rmSync(dir, { recursive: true, force: true }); });

/** What a rented machine would have: a shell, curl and tar. No Node, checkout or package folder. */
const bootEnvironment = (root: string, code: string) => ({ PATH: '/usr/bin:/bin', TMPDIR: dir, CURL_CA_BUNDLE: certificate, NODE_EXTRA_CA_CERTS: certificate, SCENOGRAPHIST_ENROLLMENT_CODE: code,
  SCENOGRAPHIST_BUNDLE_URL: `${origin}/bundle`, SCENOGRAPHIST_BUNDLE_SHA256: bundle.sha256, SCENOGRAPHIST_BUNDLE_BYTES: String(bundle.bytes), SCENOGRAPHIST_BUNDLE_ROOT: root });

test('boots from the bundle alone, enrols under the reviewed digest and renders a still', { timeout: 120_000 }, async () => {
  const take = await frozenFixture(), root = path.join(dir, 'node'), file = path.join(dir, 'agent.json');
  const { isolated } = await probeIsolation(await tempConfig({ recipeIsolation: 'required' }));
  writeFileSync(file, JSON.stringify(await tempConfig({ environment: 'test', pool: 'local', slots: 1, serviceUrl: origin, ...(isolated ? { recipeIsolation: 'required' as const } : {}) })));
  const admitted = await fleet.admit('bundled', fleetAssignmentSchema.parse({
    schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe: { id: 'render.still', version: '1' },
    params: { takeDigest: take.digest, cameraId: 'cam-1', cameraRevision: 7, profile: 'preview', seed: 7 },
    inputs: [{ name: 'take', kind: 'scene-package', bytes: take.bundle.length, sha256: await sha256Hex(take.bundle) }],
    outputs: [{ name: 'still', maxBytes: 8 * 1024 * 1024, mediaType: 'image/png' }, { name: 'still-meta', maxBytes: 64 * 1024, mediaType: 'application/json' }],
    limits: { wallClockMs: 20_000, scratchBytes: 48 * 1024 * 1024, inputBytes: 4 * 1024 * 1024 },
  }), { take: take.bundle });
  assert.equal(admitted.status, 200, await admitted.text());
  const child: ChildProcess = spawn('sh', [path.join(import.meta.dirname, 'bootstrap.sh'), '--config', file, '--run'], { env: bootEnvironment(root, await fleet.grant()), stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', ended = false;
  for (const stream of [child.stdout!, child.stderr!]) stream.on('data', d => { log += d; });
  child.once('exit', () => { ended = true; });
  try {
    let done = false;
    const end = Date.now() + 60_000;
    while (!done && !ended && Date.now() < end) { await new Promise(r => setTimeout(r, 200)); done = (await fleet.attempts('bundled'))[0]?.status === 'succeeded'; }
    assert.ok(done, log);
    const metadata = await (await fleet.open('bundled', 'still-meta')).json() as StillMetadata;
    assert.equal(metadata.evidence, 'cpu-fixture');
    assert.ok(!log.includes(`${origin}/bundle`));
  } finally { child.kill('SIGTERM'); await waitFor(() => ended); }
  assert.deepEqual(await bundleDigest(root), { state: 'available', value: `sha256:${bundle.sha256}` }, 'running the agent changes nothing in the bundle');

  // The same enrolled node, started again with one changed dependency, refuses to run.
  appendFileSync(path.join(root, 'node_modules/zod/package.json'), ' ');
  const refused = await new Promise<{ code: unknown; out: string }>(finish => execFile(path.join(root, 'bin/agent'), ['--config', file, '--run'],
    { env: bootEnvironment(root, 'unused'), timeout: 20_000 }, (error, out) => finish({ code: error?.code, out })));
  assert.equal(refused.code, 1);
  assert.match(refused.out, /zod\/package\.json was changed/);
});

test('an installed bundle with a changed, missing or added file has no digest', async () => {
  const small = await build(Buffer.from('stand-in for node')), good = path.join(dir, 'small');
  const unpack = () => { rmSync(good, { recursive: true, force: true }); mkdirSync(good); writeFileSync(`${good}.tar`, small.tar); execFileSync('tar', ['-xf', `${good}.tar`, '-C', good]); };
  const reason = async () => { const probed = await bundleDigest(good); return probed.state === 'unavailable' ? probed.reason : probed.value; };
  unpack();
  assert.equal(await reason(), `sha256:${small.sha256}`);
  writeFileSync(path.join(good, 'native/extra.ts'), '');
  assert.match(await reason(), /native\/extra\.ts is not part of the bundle/);
  unpack(); rmSync(path.join(good, 'shared/fleet.ts'));
  assert.match(await reason(), /shared\/fleet\.ts is missing/);
  // Every file is checked, also one of two with the same content.
  const byDigest = new Map<string, string[]>();
  for (const f of small.manifest.files) byDigest.set(f.sha256, [...(byDigest.get(f.sha256) ?? []), f.path]);
  const twins = [...byDigest.values()].find(paths => paths.length > 1) ?? [];
  for (const twin of twins) { unpack(); appendFileSync(path.join(good, twin), ' '); assert.match(await reason(), /was changed/, twin); }
  assert.ok(twins.length > 1 && existsSync(good));
});
