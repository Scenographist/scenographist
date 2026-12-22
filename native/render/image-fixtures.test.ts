import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { inspectPng } from './png';
import { readExr } from './exr';
import { comparePublishedStills } from './compare';
import { GPU_RENDERERS, selectBackend } from './backend';
import type { StillMetadata } from './still';

const png = await readFile(new URL('./fixtures/spec-rgb8.png', import.meta.url));
const exr = await readFile(new URL('./fixtures/spec-half-rgb.exr', import.meta.url));

test('independent PNG fixture decodes all five filter bytes and preserves exact RGB', () => {
  const image = inspectPng(png);
  assert.deepEqual([image.width, image.height], [2,5]);
  assert.deepEqual([...image.rgb], [
    10,20,30,40,50,60, 12,19,36,46,70,90, 15,29,46,53,65,78,
    106,88,91,32,66,135, 101,93,50,102,36,42,
  ]);
  assert.throws(() => inspectPng(Buffer.concat([png, Buffer.from([0])])), /IEND/);
  assert.throws(() => inspectPng(png.subarray(0, png.length - 1)), /Truncated/);
  const altered = Buffer.from(png);
  altered[altered.length - 16] ^= 1;
  assert.throws(() => inspectPng(altered), /CRC/);
});

test('independent EXR fixture reads signed linear HALF and HDR values in channel order', () => {
  const image = readExr(exr);
  assert.deepEqual([image.width, image.height, image.channels], [2, 1, ['B','G','R']]);
  assert.deepEqual([...image.linear], [1,0.5,2, -2,0.25,4]);
  const version = Buffer.from(exr);
  version[5] = 2;
  assert.throws(() => readExr(version), /version 2/);
  assert.throws(() => readExr(exr.subarray(0, exr.length - 1)), /data length/);
  const offset = Buffer.from(exr);
  // Header plus a single eight-byte offset precede an eight-byte scanline header and twelve sample bytes.
  offset.writeBigUInt64LE(4n, offset.length - 28);
  assert.throws(() => readExr(offset), /Corrupt EXR scanline/);
});

test('the off-node check scores no pixels when the published candidate digest disagrees', () => {
  const digest = createHash('sha256').update(png).digest('hex');
  const takeDigest = 'a'.repeat(64);
  const metadata = {
    take: { takeDigest }, camera: { id: 'fixture-camera', revision: 1 }, width: 2, height: 5,
    profile: 'preview', frameIndex: 0, samples: 1, seed: 7,
    color: { configDigest: 'fixture', working: 'lin_rec709', display: 'sRGB', view: 'Standard' }, backend: { kind: 'cpu-reference' }, evidence: 'cpu-fixture', output: { bytes: png.byteLength, sha256: digest, mediaType: 'image/png' },
  } as StillMetadata;
  const record = comparePublishedStills({ reference: png, candidate: png, referenceMeta: metadata, candidateMeta: metadata,
    expectedTakeDigest: takeDigest, publishedCandidateSha256: '0'.repeat(64), background: [0,0,0] });
  assert.equal(record.status, 'blocked');
  assert.deepEqual(record.blockers, ['candidate bytes do not match the published artifact digest']);
  assert.deepEqual([record.decoder, record.sampleSet, record.metrics], [null, null, []]);
});

test('a synthetic candidate probe cannot expose a renderer through the shipped GPU registry', async () => {
  assert.deepEqual(GPU_RENDERERS, []);
  const result = await selectBackend('gpu', {
    allowCpuFallback: false,
    probe: async () => ({ state: 'available', value: { adapter: 'test-device', device: 'synthetic', driver: null } }),
  });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.observed, null);
});
