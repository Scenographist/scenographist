/** #447/D12: the signing steps, with OpenSSL as the holder's separate tool and keys that live for one test. No release key exists. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startFleetService, type FleetService } from '../agent/testing/fleet-service';
import { buildBundle, type BundleManifest } from './bundle';
import { reviewBundle, TRUSTED_KEYS } from './bundle-review';
import { signatureFile, statementToSign, trustedKeyFrom } from './bundle-sign';
import { sha256 } from './canonical';

let folder: string;
before(async () => { folder = await mkdtemp(path.join(tmpdir(), 'scn-sign-')); });
after(() => rm(folder, { recursive: true, force: true }));
const at = (name: string) => path.join(folder, name), openssl = (...args: string[]) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
async function bundle(files: Record<string, string>, edit: (m: BundleManifest) => void = () => {}) {
  const entries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, text]) => ({ path: p, bytes: Buffer.from(text) }));
  const manifest: BundleManifest = { schema: 'scenographist.worker-bundle/1', revision: 'toy-1', uncontrolled: { bootImage: 'fixture', driver: 'none' },
    files: entries.map(e => ({ path: e.path, bytes: e.bytes.length, sha256: sha256(e.bytes), executable: e.path.startsWith('bin/') })) };
  edit(manifest);
  return (await buildBundle(manifest, async digest => entries.find(e => sha256(e.bytes) === digest)?.bytes ?? null)).tar;
}
/** What the holder does, on their own machine. */
async function holder(name: string) {
  openssl('genpkey', '-algorithm', 'ed25519', '-out', at(`${name}.key`));
  openssl('pkey', '-in', at(`${name}.key`), '-pubout', '-out', at(`${name}.pem`));
  return { trusted: trustedKeyFrom(name, await readFile(at(`${name}.pem`), 'utf8')), sign: async (statement: Uint8Array) => {
    await writeFile(at('statement'), statement);
    openssl('pkeyutl', '-sign', '-rawin', '-inkey', at(`${name}.key`), '-in', at('statement'), '-out', at('raw'));
    return signatureFile(name, await readFile(at('raw')));
  } };
}
const clean = { 'bin/agent': '#!/bin/sh\necho agent\n', 'recipes/still.txt': 'recipe\n' };

test('a signature made with another tool passes review, and revoking its key stops the same bundle', async () => {
  const tar = await bundle(clean), one = await holder('trial-1'), signature = await one.sign(await statementToSign(tar));
  assert.equal((await reviewBundle(tar, signature, [one.trusted])).state, 'approvable');
  assert.deepEqual((await reviewBundle(tar, signature, [{ ...one.trusted, revoked: true }])).findings, ['signed by a revoked key']);
  // Listed twice, once without the mark: revoked still wins.
  assert.deepEqual((await reviewBundle(tar, signature, [one.trusted, { ...one.trusted, revoked: true }])).findings, ['signed by a revoked key']);
  // A new key signs the same bundle again; the old signature stays refused.
  const two = await holder('trial-2'), keys = [{ ...one.trusted, revoked: true }, two.trusted];
  assert.equal((await reviewBundle(tar, await two.sign(await statementToSign(tar)), keys)).state, 'approvable');
  assert.equal((await reviewBundle(tar, signature, keys)).state, 'quarantined');
  assert.deepEqual((await reviewBundle(tar, { ...signature, keyId: 'trial-2' }, keys)).findings, ['signature does not match this bundle']);
  assert.equal(TRUSTED_KEYS.length, 0);
});

test('nobody is asked to sign a bundle with a problem', async () => {
  for (const [files, reason] of [[{ ...clean, 'agent/.env': 'A=1' }, /private file name/], [{ ...clean, 'agent/run.sh': 'npm ci\n' }, /hosted registry/]] as const) await assert.rejects(statementToSign(await bundle(files)), reason);
  const tar = await bundle(clean), changed = Buffer.from(tar);
  changed[changed.indexOf('recipe\n')] ^= 1;
  await assert.rejects(statementToSign(changed), /must not be signed/);
  await assert.rejects(statementToSign(tar.subarray(0, 1000)), /must not be signed/);
  // Left out of the mirror, so the build stops before there is anything to sign.
  await assert.rejects(bundle(clean, m => { m.files[1].sha256 = 'a'.repeat(64); }), /not in the mirror/);
});

test('a private key, another kind of key and a wrong signature are refused with a plain reason', async () => {
  await holder('trial-3');
  assert.throws(() => trustedKeyFrom('trial-3', openssl('pkey', '-in', at('trial-3.key')).toString()), /private key/);
  openssl('genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', at('ec.key'));
  assert.throws(() => trustedKeyFrom('ec-key', openssl('pkey', '-in', at('ec.key'), '-pubout').toString()), /Only Ed25519/);
  assert.throws(() => signatureFile('trial-3', new Uint8Array(63)), /64 bytes/);
  assert.throws(() => signatureFile('Trial 3', new Uint8Array(64)), /key id/);
});

test('after a key is revoked, withdrawing its bundles ends their work and stops their nodes', { timeout: 60_000 }, async () => {
  const fleet: FleetService = await startFleetService();
  try {
    const { agent, config } = await fleet.agent();
    assert.equal((await fleet.operate('release.withdraw', fleet.runtimeSha256)).status, 200);
    await assert.rejects(fleet.agent(), 'a new node with this bundle must not enrol');
    const again = await fleet.agent({}, config).then(a => a.agent, () => null);
    await again?.run(1);
    assert.deepEqual([agent.results.length, again?.results.length ?? 0], [0, 0]);
    // Final: approving the same digest again does not bring it back.
    await fleet.operate('release.approve', fleet.runtimeSha256);
    await assert.rejects(fleet.agent());
  } finally { await fleet.stop(); }
});

test('revoking a key while its bundle runs a job ends the recipe, stops the agent and frees the job', { timeout: 60_000 }, async () => {
  const fleet: FleetService = await startFleetService();
  try {
    await fleet.sql(`INSERT INTO fleet_release_signatures VALUES ('test','${fleet.runtimeSha256}','trial-key')`);
    const { agent, config, lines } = await fleet.agent({ renewEveryMs: 100 });
    const source = Buffer.from('input'), recipe = { id: 'fixture.copy', version: '1' };
    const admitted = await fleet.admit('long', { schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe, params: { steps: 190, stepMs: 100 },
      inputs: [{ name: 'source', kind: 'scene-package', bytes: source.length, sha256: sha256(source) }], outputs: [{ name: 'copy', maxBytes: 1024, mediaType: 'application/json' }],
      limits: { wallClockMs: 20_000, scratchBytes: 1024 * 1024, inputBytes: 1024 } }, { source });
    assert.equal(admitted.status, 200, await admitted.text());
    const running = agent.run(1);
    while (!(await fleet.attempts('long')).length) await new Promise(r => setTimeout(r, 50));
    await new Promise(r => setTimeout(r, 1000));
    const began = Date.now();
    assert.equal((await fleet.operate('key.revoke', 'trial-key')).status, 200);
    await running.catch(() => {});
    assert.ok(Date.now() - began < 10_000, `the agent went on for ${Date.now() - began} ms`);
    assert.deepEqual(agent.results, []);
    const [attempt] = await fleet.attempts('long');
    assert.deepEqual([attempt.status, attempt.outcome], ['queued', 'expired'], lines.join('\n'));
    await assert.rejects(fleet.agent(), 'no new node may enrol with this bundle');
    const again = await fleet.agent({}, config).then(a => a.agent, () => null);
    await again?.run(1).catch(() => {});
    assert.equal((await fleet.attempts('long')).length, 1);
  } finally { await fleet.stop(); }
});
