// The WebCrypto verifier gives the same decision as verifyIngestionRequest()
// of #582 on every case of fixtures/int-02/ingestion.json (SCENO-INT-19, #599).
// Keys are generated here at run time; none is committed.

import assert from 'node:assert/strict';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { test } from 'node:test';
import { committedMatrix, encodePublicKey, sha256Hex as nodeSha256Hex, signIngestionRequest, verifyIngestionRequest } from '../../scripts/intelligence/authority.mjs';
import { base64urlDecode, base64urlEncode, checkIngestionConfig, prepareRegistry, verifyRequest, type IngestionConfig, type SignedRequest } from '../src/verify.ts';
import { read } from './emulation.ts';

const fixtures = JSON.parse(read('scripts/intelligence/fixtures/int-02/ingestion.json'));
const config: IngestionConfig = checkIngestionConfig(committedMatrix().ingestion);

type Pair = { publicKey: KeyObject; privateKey: KeyObject };

function keyring(patch: { add?: object[]; sharePublicKey?: { keyId: string; from: string } } = {}) {
  const registry = [...fixtures.registry, ...(patch.add ?? [])];
  const names: string[] = [...registry.map((r: { keyId: string }) => r.keyId), ...fixtures.unregisteredKeys];
  const pairs: Record<string, Pair> = Object.fromEntries(names.map((n) => [n, generateKeyPairSync('ed25519')]));
  const share = patch.sharePublicKey;
  const publicKeys = registry.map((r: { keyId: string; identity: string; status: string }) => ({
    keyId: r.keyId,
    identity: r.identity,
    algorithm: 'Ed25519',
    publicKey: encodePublicKey(pairs[share?.keyId === r.keyId ? share.from : r.keyId].publicKey),
    status: r.status,
  }));
  return { pairs, publicKeys };
}

// The same construction as buildCase() in scripts/intelligence/authority.test.mjs.
function buildCase(c: any, pairs: Record<string, Pair>, now: number): SignedRequest {
  const { sign, send = {} } = c;
  const body = typeof sign.body === 'string' ? sign.body : sign.body.repeat.repeat(sign.body.count);
  const request = signIngestionRequest({ method: sign.method ?? 'POST', path: sign.path, body, keyId: sign.keyId ?? sign.key, privateKey: pairs[sign.key].privateKey, timestamp: now + sign.timestampOffset, nonce: sign.nonce });
  if ('path' in send) request.path = send.path;
  if ('body' in send) request.body = send.body;
  if (send.recomputeDigest) request.headers['x-sceno-content-sha256'] = nodeSha256Hex(request.body);
  if (send.bodyAsBytes) request.body = new TextEncoder().encode(request.body);
  if ('timestampOffset' in send) request.headers['x-sceno-timestamp'] = String(now + send.timestampOffset);
  if (send.tamperSignature) {
    const s = request.headers['x-sceno-signature'];
    request.headers['x-sceno-signature'] = (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
  }
  if (send.dropHeader) delete request.headers[send.dropHeader];
  if (send.upperCaseHeader) {
    request.headers[send.upperCaseHeader.toUpperCase()] = request.headers[send.upperCaseHeader];
    delete request.headers[send.upperCaseHeader];
  }
  return request;
}

const claimFor = (mode: string | undefined) => (mode === 'throws' ? () => Promise.reject(new Error('store down')) : () => Promise.resolve(mode === 'seen' ? 'seen' : 'claimed'));
const pick = (d: Record<string, unknown>) => ({ allow: d.allow, reason: d.reason, status: d.status, identity: d.identity, kind: d.kind, nonceExpiresAt: d.nonceExpiresAt });

test('every int-02 ingestion case: the WebCrypto verifier answers as authority.mjs and as the fixture expects', async () => {
  const base = keyring();
  const now = fixtures.now;
  assert.ok(fixtures.cases.length >= 33);
  for (const id of ['N-36', 'N-37']) assert.ok(fixtures.cases.some((c: any) => c.id === id), `${id}: the kill-switch cases are present`);
  for (const c of fixtures.cases) {
    const { pairs, publicKeys } = c.registryPatch ? keyring(c.registryPatch) : base;
    const request = buildCase(c, pairs, now);
    const reference = await verifyIngestionRequest({ request, now, claimNonce: claimFor(c.nonceSeen), publicKeys });
    const registry = await prepareRegistry(publicKeys, config);
    const ported = await verifyRequest({ request, now, claimNonce: claimFor(c.nonceSeen), registry, config });
    assert.deepEqual(pick(ported as never), pick(reference), `${c.id}: same decision as authority.mjs`);
    for (const [k, v] of Object.entries(c.expected)) assert.deepEqual((ported as unknown as Record<string, unknown>)[k], v, `${c.id}: ${k}`);
  }
});

test('the nonce is claimed once, last, and only for a request that passes every other check', async () => {
  const { pairs, publicKeys } = keyring();
  const registry = await prepareRegistry(publicKeys, config);
  const now = fixtures.now;
  for (const c of fixtures.cases.filter((x: any) => !x.registryPatch)) {
    const calls: unknown[] = [];
    const claim = (...args: unknown[]) => (calls.push(args), 'claimed');
    const d = await verifyRequest({ request: buildCase(c, pairs, now), now, claimNonce: claim, registry, config });
    const reachesClaim = d.allow || d.reason === 'replayed-nonce' || d.reason === 'nonce-store-unavailable';
    assert.equal(calls.length, reachesClaim || c.expected.allow ? 1 : 0, `${c.id}`);
  }
});

test('a claim answer other than claimed or seen fails closed', async () => {
  const { pairs, publicKeys } = keyring();
  const registry = await prepareRegistry(publicKeys, config);
  const n01 = fixtures.cases.find((c: any) => c.id === 'N-01');
  for (const answer of [true, false, undefined, 'CLAIMED', 1, {}]) {
    const d = await verifyRequest({ request: buildCase(n01, pairs, fixtures.now), now: fixtures.now, claimNonce: () => answer, registry, config });
    assert.equal(d.reason, 'nonce-store-unavailable', String(answer));
  }
});

test('prepareRegistry refuses every malformed registry', async () => {
  const { publicKeys } = keyring();
  const good = await prepareRegistry(publicKeys, config);
  assert.equal(good.ok, true);
  const k = publicKeys[0];
  const bad: unknown[] = [
    null, {}, 'x', Array(65).fill(k),
    [{ ...k, extra: 1 }], [{ ...k, algorithm: 'RSA' }], [{ ...k, status: 'paused' }], [{ ...k, keyId: 'X' }],
    [{ ...k, publicKey: k.publicKey.slice(0, 42) + '=' }], [k, { ...k }], [k, { ...publicKeys[1], publicKey: k.publicKey }],
    [k, { ...k, keyId: 'collector-k8', publicKey: publicKeys[1].publicKey, status: 'active' }, { ...k, keyId: 'collector-k7', publicKey: publicKeys[2].publicKey, status: 'active' }],
  ];
  for (const rows of bad) assert.equal((await prepareRegistry(rows, config)).ok, false, JSON.stringify(rows)?.slice(0, 80));
});

test('base64url decoding is strict', () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  assert.deepEqual(base64urlDecode(base64urlEncode(bytes)), bytes);
  for (const bad of ['AA=', 'A', 'AB', '+/', 'A B', 'AAB']) assert.equal(base64urlDecode(bad), null, bad);
});
