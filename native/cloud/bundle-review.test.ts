/** #447 review of a bundle before approval. Toy files and throwaway keys made in this process; no release key exists. */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { buildBundle, type BundleManifest } from './bundle';
import { readBundle, reviewBundle, statementBytes, statementFor, TRUSTED_KEYS, type BundleSigner, type TrustedKey } from './bundle-review';
import { sha256 } from './canonical';

function throwaway(keyId: string): { signer: BundleSigner; trusted: TrustedKey } {
  const { privateKey } = generateKeyPairSync('ed25519');
  return { signer: { keyId, sign: async bytes => sign(null, bytes, privateKey).toString('base64url') },
    trusted: { keyId, publicKey: privateKey.export({ format: 'jwk' }).x! } };
}
const { signer, trusted } = throwaway('fixture-1');
async function bundle(files: Record<string, string>) {
  const entries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, text]) => ({ path, bytes: Buffer.from(text) }));
  const manifest: BundleManifest = { schema: 'scenographist.worker-bundle/1', revision: 'toy-1', uncontrolled: { bootImage: 'fixture', driver: 'none' },
    files: entries.map(({ path, bytes }) => ({ path, bytes: bytes.length, sha256: sha256(bytes), executable: path.startsWith('bin/') })) };
  return (await buildBundle(manifest, async digest => entries.find(e => sha256(e.bytes) === digest)?.bytes ?? null)).tar;
}
const signed = async (tar: Uint8Array, by = signer) => ({ keyId: by.keyId, signature: await by.sign(statementBytes(statementFor(tar, 'toy-1'))) });
const clean = { 'bin/agent': '#!/bin/sh\necho agent\n', 'recipes/still.txt': 'recipe\n' };

test('a clean bundle with a trusted signature can be approved, and the signature belongs to those bytes', async () => {
  const tar = await bundle(clean), signature = await signed(tar);
  assert.deepEqual(await reviewBundle(tar, signature, [trusted]), { bundleSha256: sha256(tar), state: 'approvable', findings: [] });
  const other = await bundle({ ...clean, 'recipes/still.txt': 'changed\n' });
  assert.deepEqual((await reviewBundle(other, signature, [trusted])).findings, ['signature does not match this bundle']);
});

test('no bundle can be approved while no release key is trusted', async () => {
  assert.equal(TRUSTED_KEYS.length, 0);
  const tar = await bundle(clean);
  assert.deepEqual((await reviewBundle(tar, await signed(tar))).findings, ['signed by a key that is not trusted']);
  assert.deepEqual((await reviewBundle(tar, null, [trusted])).findings, ['not signed']);
  assert.deepEqual((await reviewBundle(tar, await signed(tar), [{ ...trusted, revoked: true }])).findings, ['signed by a revoked key']);
  assert.deepEqual((await reviewBundle(tar, await signed(tar, { ...throwaway('fixture-1').signer }), [trusted])).findings, ['signature does not match this bundle']);
});

test('altered bytes, extra files, links, repeats and data after the end stay in quarantine', async () => {
  const tar = await bundle(clean), quarantined = async (bytes: Uint8Array, reason: RegExp) => {
    const review = await reviewBundle(bytes, await signed(bytes), [trusted]);
    assert.equal(review.state, 'quarantined');
    assert.match(review.findings.join('\n'), reason);
  };
  const altered = Buffer.from(tar); altered[altered.indexOf('recipe\n')] ^= 1;
  await quarantined(altered, /recipes\/still\.txt is not in the mirror/);
  await quarantined(Buffer.concat([tar, Buffer.from('hidden')]), /not what its manifest builds/);
  // An extra entry in front of the end marker.
  const extra = Buffer.from(await bundle({ 'x/extra': 'x' })), entry = extra.subarray(-2048, -1024);
  await quarantined(Buffer.concat([tar.subarray(0, -1024), entry, Buffer.alloc(1024)]), /not what its manifest builds/);
  await quarantined(Buffer.concat([tar.subarray(0, -1024), tar.subarray(-2048, -1024), Buffer.alloc(1024)]), /appears twice/);
  const link = Buffer.from(tar); link[link.length - 2048 + 156] = 0x32;
  await quarantined(link, /not a plain file/);
  await quarantined(Buffer.from('not a tar'.padEnd(600, 'x')), /unreadable/);
  assert.deepEqual([...readBundle(tar).keys()], ['bundle.json', 'bin/agent', 'recipes/still.txt']);
});

test('finds secrets and hosted registries by file and kind, and never repeats the value', async () => {
  const value = 'A'.repeat(36), cases: [Record<string, string>, RegExp][] = [
    [{ 'agent/identity.json': '{}' }, /identity\.json: private file name/],
    [{ 'agent/.env': 'A=1' }, /private file name/],
    [{ 'agent/a.txt': `-----BEGIN ${'PRIVATE'} KEY-----` }, /a\.txt: private key/],
    [{ 'agent/a.txt': `x ghp_${value} y` }, /a\.txt: GitHub token/],
    [{ 'agent/a.txt': `https://user:${value}@example.test/` }, /link with credentials/],
    [{ 'agent/run.sh': 'npm ci\n' }, /run\.sh: hosted registry, line 1/],
  ];
  for (const [files, reason] of cases) {
    const tar = await bundle({ ...clean, ...files }), { state, findings } = await reviewBundle(tar, await signed(tar), [trusted]);
    assert.equal(state, 'quarantined');
    assert.match(findings.join('\n'), reason);
    assert.ok(!findings.join('\n').includes(value));
  }
});
