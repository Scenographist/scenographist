/** #447 offline: toy text files, a local web server and a stand-in agent. No real bundle, store, registry or node. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildBundle, bundleProblems, registryFindings, type BundleManifest } from './bundle';
import { sha256 } from './canonical';

const script = path.join(import.meta.dirname, 'bootstrap.sh');
/** Stands in for the agent: its first act is to ask for enrolment. */
const agent = Buffer.from('#!/bin/sh\ncurl --fail --silent --request POST "$CONTROL/enroll"\necho "agent $* link=${SCENOGRAPHIST_BUNDLE_URL:-none}"\n');
const recipe = Buffer.from('synthetic recipe\n');
const inputs = new Map([agent, recipe].map(bytes => [sha256(bytes), bytes as Uint8Array]));
const mirror = async (digest: string) => inputs.get(digest) ?? null;
const file = (name: string, bytes: Uint8Array, executable = false) => ({ path: name, bytes: bytes.byteLength, sha256: sha256(bytes), executable });
const manifest = (): BundleManifest => ({
  schema: 'scenographist.worker-bundle/1', revision: 'toy-1',
  files: [file('bin/agent', agent, true), file('recipes/toy.txt', recipe)],
  uncontrolled: { bootImage: 'fixture-image', driver: 'none' },
});

test('the same manifest gives the same bytes, and any change gives another digest', async () => {
  const first = await buildBundle(manifest(), mirror), again = await buildBundle(manifest(), mirror);
  assert.deepEqual(first.tar, again.tar);
  const other = manifest();
  other.uncontrolled.driver = 'another';
  assert.notEqual((await buildBundle(other, mirror)).sha256, first.sha256);
});

test('the build stops when an input is missing or altered', async () => {
  await assert.rejects(buildBundle(manifest(), async () => null), /bin\/agent is not in the mirror/);
  await assert.rejects(buildBundle(manifest(), async digest => (digest === sha256(recipe) ? Buffer.from('Synthetic recipe\n') : mirror(digest))), /recipes\/toy.txt does not match its digest/);
});

test('a manifest cannot name a path outside the bundle, repeat one or omit what the digest leaves out', () => {
  assert.deepEqual(bundleProblems(manifest()), []);
  for (const bad of ['../agent', '/bin/agent', 'bin/../../agent', 'bin//agent', './agent', 'bundle.json', 'a'.repeat(100)])
    assert.ok(bundleProblems({ ...manifest(), files: [{ ...file('x', recipe), path: bad }] }).length, bad);
  assert.ok(bundleProblems({ ...manifest(), files: [file('x', recipe), file('x', recipe)] }).length);
  assert.ok(bundleProblems({ ...manifest(), files: [file('b', recipe), file('a', recipe)] }).length);
  assert.ok(bundleProblems({ ...manifest(), uncontrolled: undefined }).length);
});

test('the boot script reaches no hosted registry, and the check finds one', () => {
  assert.deepEqual(registryFindings(readFileSync(script, 'utf8')), []);
  for (const line of ['FROM ghcr.io/example/base', 'docker pull base', 'npm ci', 'curl https://registry.npmjs.org/x', 'apt-get install curl'])
    assert.equal(registryFindings(`# first\n${line}`).length, 1, line);
});

let server: Server, origin: string, dir: string, served: Buffer, good: Awaited<ReturnType<typeof buildBundle>>;
let enrolled = 0, moved = false;
before(async () => {
  good = await buildBundle(manifest(), mirror);
  dir = mkdtempSync(path.join(tmpdir(), 'bundle-test-'));
  server = createServer((request, response) => {
    if (request.url === '/enroll') { enrolled++; response.end(); return; }
    if (moved && request.url?.startsWith('/bundle')) { response.writeHead(302, { location: '/elsewhere' }).end(); return; }
    response.end(served);
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

let runs = 0;
async function boot(bytes: Buffer, change: Record<string, string> = {}) {
  served = bytes; enrolled = 0;
  const root = path.join(dir, `node-${++runs}`), temp = mkdtempSync(path.join(dir, 'tmp-'));
  const result = await new Promise<{ code: number; stdout: string; stderr: string }>(done => execFile('sh', [script, '--run'], {
    env: {
      PATH: process.env.PATH, TMPDIR: temp, CONTROL: origin, SCENOGRAPHIST_BUNDLE_URL: `${origin}/bundle?signature=private`,
      SCENOGRAPHIST_BUNDLE_SHA256: good.sha256, SCENOGRAPHIST_BUNDLE_BYTES: String(good.bytes), SCENOGRAPHIST_BUNDLE_ROOT: root, ...change,
    },
  }, (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, stdout, stderr })));
  assert.ok(!(result.stdout + result.stderr).includes('signature=private'), 'the link was printed');
  assert.deepEqual(readdirSync(temp), [], 'the download was left behind');
  return { ...result, enrolled, unpacked: existsSync(root), root };
}

test('the exact bundle is unpacked and its agent enrols', async () => {
  const run = await boot(good.tar);
  assert.deepEqual([run.code, run.stdout, run.enrolled], [0, 'agent --run link=none\n', 1]);
  assert.equal(readFileSync(path.join(run.root, 'recipes/toy.txt'), 'utf8'), recipe.toString());
  assert.equal(JSON.parse(readFileSync(path.join(run.root, 'bundle.json'), 'utf8')).uncontrolled.bootImage, 'fixture-image');
});

test('an altered, short, long or redirected bundle is refused before anything asks for enrolment', async () => {
  const altered = Buffer.from(good.tar);
  altered[altered.indexOf('synthetic')] ^= 1;
  const refused = async (run: ReturnType<typeof boot>, reason: RegExp) => {
    const { code, stderr, enrolled, unpacked } = await run;
    assert.deepEqual([code, enrolled, unpacked], [1, 0, false]);
    assert.match(stderr, reason);
  };
  await refused(boot(altered), /digest differs/);
  await refused(boot(good.tar.subarray(0, -512)), /size differs/);
  await refused(boot(Buffer.concat([good.tar, Buffer.alloc(512)])), /download failed/);
  moved = true;
  await refused(boot(good.tar), /size differs/).finally(() => { moved = false; });
});

test('bad settings stop before any download', async () => {
  const changes: Record<string, string>[] = [{ SCENOGRAPHIST_BUNDLE_SHA256: '' }, { SCENOGRAPHIST_BUNDLE_SHA256: good.sha256.toUpperCase() }, { SCENOGRAPHIST_BUNDLE_SHA256: good.sha256.slice(1) },
    { SCENOGRAPHIST_BUNDLE_BYTES: '' }, { SCENOGRAPHIST_BUNDLE_BYTES: '-1' }, { SCENOGRAPHIST_BUNDLE_URL: '' }];
  for (const change of changes) {
    const run = await boot(good.tar, change);
    assert.deepEqual([run.code, run.enrolled, run.unpacked], [1, 0, false], JSON.stringify(change));
  }
  const existing = await boot(good.tar, { SCENOGRAPHIST_BUNDLE_ROOT: dir });
  assert.deepEqual([existing.code, existing.enrolled], [1, 0]);
});
