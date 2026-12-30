/**
 * #391 backend seam and image comparison, #392 frame-recovery gaps:
 * S07 December 12 tasks 51–80. Run: node --import tsx --test native/render/*.test.ts
 * Fixture results only. No GPU backend exists: every "candidate" here is a CPU
 * render or a deliberate perturbation of one, used to prove the comparator.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { backendInput, KERNELS, materialBindings, outputBackendRecord, profileFor, projectWithMatrix, selectBackend, viewProjection, type DeviceProbe } from './backend';
import { displayByte } from './color';
import { compareStills, decodeComparisonPng, DEFAULT_TOLERANCES, readSwatches, swatchChart, withReview } from './compare';
import { encodePng } from './png';
import { PROFILES } from './profiles';
import { projectPoint, RENDER_DEFAULTS } from './raster';
import { resolveScene } from './scene';
import { renderSequence, sequenceManifest, type SequenceRun } from './sequence';
import { planDigest } from './shot';
import { renderStill, type StillResult } from './still';
import { readTake } from './take-manifest';
import { COLOURS, frozenFixture, PATCHES, REVISION } from './testing/fixture';
import { h2Plan } from './testing/shot-plan';

const here = path.dirname(fileURLToPath(import.meta.url));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const PIN = JSON.parse(await readFile(path.join(here, 'fixtures', 'reference-still.json'), 'utf8'));
const takeA = await frozenFixture();
const still = (profile: 'preview' | 'final', engine = 'pinned-reference', take = takeA) => renderStill(take.bundle, { takeDigest: take.digest, cameraId: 'cam-1', profile, seed: 7 }, engine);
const BG = RENDER_DEFAULTS.background.map(displayByte) as [number, number, number];
const present: DeviceProbe = async () => ({ state: 'available', value: { adapter: 'synthetic-adapter', device: 'Synthetic GPU', driver: '000.00' } });
const absent: DeviceProbe = async () => ({ state: 'unavailable', reason: 'no /dev/nvidia* or /dev/dri in this container' });

/** A perturbed copy of a still: content shifted right by `dx` (the left column is repeated, so nothing new enters at the frame border) and/or foreground tinted by `tint` levels. */
function perturb(r: StillResult, o: { dx?: number; tint?: number }): { png: Uint8Array; meta: StillResult['metadata'] } {
  const { width: W, height: H } = r.metadata, src = decodeComparisonPng(r.png).rgb, out = new Uint8Array(src.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = Math.max(0, x - (o.dx ?? 0)), i = (y * W + x) * 3;
    const j = (y * W + sx) * 3, fg = Math.max(...[0, 1, 2].map(c => Math.abs(src[j + c] - BG[c]))) > 3;
    for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, src[j + c] + (fg ? o.tint ?? 0 : 0));
  }
  const png = encodePng(out, W, H);
  return { png, meta: { ...r.metadata, output: { ...r.metadata.output, bytes: png.length, sha256: sha(png) } } };
}

describe('#391 GPU recipe adapter seam (tasks 51–60)', () => {
  it('51: lists every kernel the scene subset needs, each traced to the CPU reference', () => {
    assert.deepEqual(KERNELS.map(k => k.id), ['world-to-view', 'near-clip', 'perspective-project', 'coverage', 'depth-test', 'perspective-correct-interpolation', 'texture-nearest', 'lambert-point-lights', 'proxy-hatch', 'sample-accumulate', 'id-pass', 'display-encode']);
    for (const k of KERNELS) { assert.ok(k.cpu.length > 10); assert.ok(k.parity.length > 5); }
  });
  it('52: profile dimensions are the same table whichever backend is selected', async () => {
    const cpu = await selectBackend('cpu', { allowCpuFallback: false }), gpu = await selectBackend('gpu', { probe: absent, allowCpuFallback: true });
    for (const name of ['preview', 'final'] as const) assert.equal(profileFor(cpu, name), profileFor(gpu, name));
    assert.deepEqual([PROFILES.preview.width, PROFILES.preview.height, PROFILES.final.width, PROFILES.final.height], [320, 180, 1280, 720]);
  });
  it('53–56: the device probe is injected; unavailable is a clear status; requested and observed differ; fallback is labelled CPU', async () => {
    const strict = await selectBackend('gpu', { probe: absent, allowCpuFallback: false });
    assert.deepEqual({ status: strict.status, observed: strict.observed, label: strict.label }, { status: 'unavailable', observed: null, label: 'none' });
    assert.equal(strict.reason, 'GPU unavailable: no /dev/nvidia* or /dev/dri in this container');
    const fallback = await selectBackend('gpu', { probe: absent, allowCpuFallback: true });
    assert.deepEqual({ requested: fallback.requested, status: fallback.status, observed: fallback.observed, label: fallback.label }, { requested: 'gpu', status: 'fallback', observed: { kind: 'cpu-reference', device: 'cpu' }, label: 'cpu' });
    // A device alone does not make a GPU render: this build ships no GPU renderer.
    const deviceOnly = await selectBackend('gpu', { probe: present, allowCpuFallback: true });
    assert.equal(deviceOnly.status, 'fallback');
    assert.equal(deviceOnly.reason, 'GPU Synthetic GPU present, but this build has no GPU renderer');
    assert.deepEqual(deviceOnly.probe, await present());
    const hypothetical = await selectBackend('gpu', { probe: present, allowCpuFallback: false, gpuRenderers: ['future-gpu'] });
    assert.equal(hypothetical.label, 'gpu');
    assert.equal((await selectBackend('gpu', { allowCpuFallback: false })).reason, 'GPU unavailable: no GPU device probe installed in this build');
  });
  it('57: a backend reads the immutable bundle only through the current take reader, digest-checked', () => {
    const before = sha(takeA.bundle), take = backendInput(takeA.bundle, takeA.digest);
    assert.equal(take.digest, takeA.digest);
    assert.equal(sha(takeA.bundle), before);
    assert.throws(() => backendInput(takeA.bundle, '0'.repeat(64)));
  });
  it('58: the 4×4 camera matrix a GPU vertex stage would use matches the CPU projection; float32 error is bounded', () => {
    const take = readTake(takeA.bundle, takeA.digest), scene = resolveScene(take), r = still('preview'), cam = r.camera;
    for (const [W, H] of [[320, 180], [1280, 720]]) {
      const m = viewProjection(cam, W, H);
      let maxF64 = 0, maxF32 = 0, n = 0;
      for (const tri of scene.triangles) for (const p of tri.p) {
        const ref = projectPoint(cam, W, H, p);
        if (!ref) continue;
        const a = projectWithMatrix(m, W, H, p), b = projectWithMatrix(m, W, H, p, Math.fround);
        maxF64 = Math.max(maxF64, Math.abs(a[0] - ref[0]), Math.abs(a[1] - ref[1]), Math.abs(a[2] - ref[2]));
        maxF32 = Math.max(maxF32, Math.abs(b[0] - ref[0]), Math.abs(b[1] - ref[1]));
        n++;
      }
      assert.ok(n > 50, `${n} vertices`);
      assert.ok(maxF64 < 1e-9, `float64 max error ${maxF64}`);
      assert.ok(maxF32 < 0.01, `float32 max error ${maxF32} px at ${W}×${H}`);
    }
  });
  it('59: material bindings are in one deterministic order with a stated colour source', () => {
    const take = readTake(takeA.bundle, takeA.digest);
    const a = materialBindings(resolveScene(take)), b = materialBindings(resolveScene(readTake(takeA.bundle, takeA.digest)));
    assert.deepEqual(a, b);
    assert.deepEqual(a.map(x => x.id), [...a.map(x => x.id)].sort());
    assert.deepEqual(a.filter(x => x.source === 'texture×base').map(({ id, version, lighting }) => [id.slice(-2), version, lighting]), [['#0', 7, 'unlit']]);
    assert.deepEqual(a.map(x => x.slot), a.map((_, i) => i));
    assert.equal(a.filter(x => x.source === 'base-constant' && x.lighting === 'lambert').length, Object.keys(COLOURS).length + 1, 'the palette, and the grey of a part without a material');
  });
  it('60: output metadata records a CPU fallback and cannot claim device execution', async () => {
    const r = still('preview');
    const fallback = await selectBackend('gpu', { probe: present, allowCpuFallback: true });
    assert.deepEqual(outputBackendRecord(r.metadata, fallback), { evidence: 'cpu-fixture', requested: 'gpu', executed: 'cpu-reference', label: 'cpu', fallback: true, deviceExecution: false, reason: 'GPU Synthetic GPU present, but this build has no GPU renderer' });
    const claimed = await selectBackend('gpu', { probe: present, allowCpuFallback: false, gpuRenderers: ['future-gpu'] });
    assert.throws(() => outputBackendRecord(r.metadata, claimed), /Selection says GPU but the output came from the CPU reference/);
    const none = await selectBackend('gpu', { probe: absent, allowCpuFallback: false });
    assert.throws(() => outputBackendRecord(r.metadata, none), /No output can exist/);
  });
});

describe('#391 image comparison (tasks 61–70)', () => {
  let preview: StillResult, final: StillResult;
  before(() => { preview = still('preview'); final = still('final'); });
  const compare = (ref: StillResult, png: Uint8Array, meta: StillResult['metadata'], expected = takeA.digest) =>
    compareStills({ reference: ref.png, referenceMeta: ref.metadata, candidate: png, candidateMeta: meta, expectedTakeDigest: expected, background: BG });

  it('61: pins the source and decoded RGB everywhere and compressed bytes on the recorded runtime', () => {
    assert.equal(takeA.digest, PIN.takeDigest);
    const recorded = (runtime: Record<string, string>) => Object.entries(runtime).every(([key, value]) =>
      ({ node: process.versions.node, platform: process.platform, arch: process.arch, zlib: process.versions.zlib } as Record<string, string>)[key] === value);
    for (const [profile, image] of [['preview', preview], ['final', final]] as const) {
      const pin = PIN[profile];
      assert.equal(sha(decodeComparisonPng(image.png).rgb), pin.rgbSha256);
      assert.equal(sha(still(profile).png), sha(image.png), 'A repeated render on this runtime keeps identical bytes');
      if (recorded(PIN.runtime)) assert.deepEqual([sha(image.png), image.png.length], [pin.sha256, pin.bytes]);
    }
    assert.deepEqual(preview.metadata.camera, PIN.preview.camera);
  });
  it('62: preview and final dimensions by the RGB8 comparison reader', () => {
    const p = decodeComparisonPng(preview.png), f = decodeComparisonPng(final.png);
    assert.deepEqual([p.width, p.height, f.width, f.height], [PIN.preview.width, PIN.preview.height, PIN.final.width, PIN.final.height]);
    assert.equal(p.decoder, 'scenographist.rgb8-png/1');
  });
  it('63: synthetic swatches survive encode and decode numerically', () => {
    const colors = PATCHES.map(p => p.srgb), chart = swatchChart(colors, 24);
    const read = readSwatches(decodeComparisonPng(encodePng(chart.rgb, chart.width, chart.height)), colors.length, 24);
    read.forEach((c, k) => assert.deepEqual(c, colors[k], PATCHES[k].name));
    const tinted = swatchChart(colors.map(([r, g, b]) => [Math.min(255, r + 3), g, b] as [number, number, number]), 24);
    const off = readSwatches(decodeComparisonPng(encodePng(tinted.rgb, tinted.width, tinted.height)), colors.length, 24);
    assert.ok(off.some((c, k) => c[0] !== colors[k][0]));
  });
  it('64–67: an identical candidate is accepted on silhouette, edge band and interior material, with metric, tolerance and sample set recorded', () => {
    const rec = compare(final, final.png, final.metadata);
    assert.equal(rec.status, 'accepted');
    assert.deepEqual(rec.metrics.map(m => [m.name, m.value, m.tolerance, m.comparator, m.pass]), [
      ['silhouette-iou', 1, 0.98, '>=', true], ['mask-disagreement-outside-edge-band', 0, 0.001, '<=', true], ['interior-material-mean-abs-levels', 0, 2, '<=', true],
    ]);
    assert.deepEqual(rec.tolerances, DEFAULT_TOLERANCES);
    assert.equal(rec.sampleSet!.pixels, 1280 * 720);
    assert.ok(rec.sampleSet!.referenceForeground > 100_000 && rec.sampleSet!.interior > 50_000 && rec.sampleSet!.band > 1_000, JSON.stringify(rec.sampleSet));
    assert.deepEqual(rec.sampleSet!.backgroundRgb, BG);
  });
  it('66: a one-pixel edge shift stays inside the edge band; a four-pixel shift does not', () => {
    const one = perturb(final, { dx: 1 }), four = perturb(final, { dx: 4 });
    const r1 = compare(final, one.png, one.meta), r4 = compare(final, four.png, four.meta);
    assert.equal(r1.metrics[1].value, 0, 'all 1 px disagreements lie in the band');
    assert.equal(r4.metrics[1].pass, false);
    assert.equal(r4.status, 'rejected');
  });
  it('65, 68: a material tint is caught on interior pixels only, independent of the background, and rejects the comparison', () => {
    const tinted = perturb(final, { tint: 6 }), rec = compare(final, tinted.png, tinted.meta);
    assert.equal(rec.metrics[0].pass, true, 'silhouette unchanged');
    assert.ok(rec.metrics[2].value > 2 && rec.metrics[2].value <= 6, `interior mean ${rec.metrics[2].value}`);
    assert.equal(rec.status, 'rejected');
  });
  it('69: a candidate from another take, camera or size is blocked before any pixel is scored', async () => {
    const takeB = await frozenFixture({ take: 'B' }), other = still('final', 'pinned-reference', takeB);
    const rec = compare(final, other.png, other.metadata);
    assert.equal(rec.status, 'blocked');
    assert.deepEqual(rec.blockers, ['candidate is not from the expected take', `camera cam-1@${REVISION.B} differs from cam-1@${REVISION.A}`]);
    assert.deepEqual([rec.metrics, rec.sampleSet, rec.decoder], [[], null, null]);
    assert.match(compare(final, preview.png, preview.metadata).blockers.join(), /profiles differ/);
    assert.match(compare(final, final.png, { ...final.metadata, output: { ...final.metadata.output, sha256: '0'.repeat(64) } }).blockers.join(), /do not match their metadata/);
  });
  it('70: a screenshot review is recorded beside the metrics and cannot change them', () => {
    const tinted = perturb(final, { tint: 6 }), rec = compare(final, tinted.png, tinted.meta);
    const reviewed = withReview(rec, { state: 'reviewed', reviewer: 'render-reviewer (role)', verdict: 'looks-equivalent', notes: 'synthetic', at: '2026-12-11T12:00:00Z' });
    assert.equal(reviewed.status, 'rejected');
    assert.deepEqual(reviewed.metrics, rec.metrics);
    assert.deepEqual(rec.review, { state: 'pending' });
  });
});

const SHOT = await h2Plan('engine-a');
describe('#392 frame recovery gaps (tasks 71–80)', () => {
  const ENGINE = 'engine-a', { take: takeFile, plan } = SHOT, take = readTake(takeFile.bundle, takeFile.digest);
  let dir = '', first: SequenceRun;
  before(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'shot-rec-')); first = await renderSequence(dir, take, plan, ENGINE); });
  const fresh = async () => { const d = await mkdtemp(path.join(os.tmpdir(), 'shot-rec-')); await cp(dir, d, { recursive: true }); return d; };

  it('71–72: the pinned shot fixture identifies its plan, and every frame names the source take', async () => {
    assert.match(planDigest(plan), /^[0-9a-f]{64}$/);
    assert.equal(planDigest((await h2Plan(ENGINE)).plan), planDigest(plan));
    for (const f of first.frames) assert.deepEqual(f.take, { takeId: plan.take.takeId, takeDigest: takeFile.digest });
  });
  it('73: the selected backend is recorded per frame and once for the sequence; mixed backends are refused', () => {
    for (const f of first.frames) assert.deepEqual(f.backend, { kind: 'cpu-reference' });
    const m = sequenceManifest(plan, first.frames);
    assert.deepEqual([m.backend, m.evidence], [{ kind: 'cpu-reference' }, 'cpu-fixture']);
    const mixed = first.frames.map((f, i) => (i === 3 ? { ...f, backend: { kind: 'gpu' } as unknown as typeof f.backend } : f));
    assert.throws(() => sequenceManifest(plan, mixed), /do not share one recorded backend/);
  });
  it('74–76: a frame missing after the first attempt is detected and rendered alone; the others keep their digests', async () => {
    const d = await fresh(), victim = first.frames.find(f => f.index === 7)!;
    const digests = async () => new Map(await Promise.all((await readdir(path.join(d, 'frames'))).filter(f => f.endsWith('.exr')).map(async f => [f, sha(await readFile(path.join(d, 'frames', f)))] as [string, string])));
    const beforeRun = await digests();
    await rm(path.join(d, 'frames', victim.file));
    const run = await renderSequence(d, take, plan, ENGINE);
    assert.deepEqual([run.repaired, run.rendered], [[7], []]);
    assert.equal(run.kept.length, 23);
    const afterRun = await digests();
    for (const [file, digest] of beforeRun) assert.equal(afterRun.get(file), digest, file);
  });
  it('77: mismatched historical frame records are refused by default, or excluded on request and kept for audit', async () => {
    const d = await fresh(), other = (await h2Plan('engine-b')).plan;
    await assert.rejects(renderSequence(d, take, other, 'engine-b'), /refusing to mix/);
    const run = await renderSequence(d, take, other, 'engine-b', { foreign: 'exclude' });
    assert.equal(run.excluded.length, 24);
    assert.deepEqual(run.kept, []);
    assert.equal(run.frames.every(f => f.renderer.engineDigest === 'engine-b'), true);
    const audit = (await readFile(path.join(d, 'journal.excluded.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(audit.length, 24);
    const again = await renderSequence(d, take, other, 'engine-b');
    assert.equal(again.kept.length, 24);
  });
  it('repairs only the frame with corrupted metadata, even after a torn journal append', async () => {
    const d = await fresh(), victim = first.frames.find(frame => frame.index === 12)!;
    await appendFile(path.join(d, 'journal.jsonl'), '{"index":');
    await writeFile(path.join(d, 'frames', victim.file.replace(/\.exr$/, '.json')), '{bad');
    const run = await renderSequence(d, take, plan, ENGINE);
    assert.deepEqual([run.repaired, run.rendered, run.kept.length], [[12], [], 23]);
    const manifest = sequenceManifest(plan, run.frames);
    assert.deepEqual(manifest.sequence.map(frame => frame.sha256), first.frames.map(frame => frame.output.sha256));
    assert.equal((await renderSequence(d, take, plan, ENGINE)).kept.length, 24);
  });

  it('78: sequence release waits for every frame: an interrupted run cannot produce a manifest', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'shot-rec-'));
    const run = await renderSequence(d, take, plan, ENGINE, { interrupt: i => (i === 12 ? 'truncate' : undefined) });
    assert.deepEqual(run.interrupted, [12]);
    const recovered = await renderSequence(d, take, plan, ENGINE);
    assert.deepEqual([recovered.repaired, recovered.rendered], [[12], []]);
    const accepted = new Map(run.frames.map(frame => [frame.index, frame.output.sha256]));
    for (const frame of recovered.frames) if (frame.index !== 12) assert.equal(frame.output.sha256, accepted.get(frame.index));
    assert.equal(sequenceManifest(plan, recovered.frames).durationSeconds, '24/24');
    assert.throws(() => sequenceManifest(plan, run.frames), /needs frames 0–23 exactly once/);
  });
});
