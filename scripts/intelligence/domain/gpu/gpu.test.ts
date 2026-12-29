// SCENO-INT-14 (#594). Run: node --import tsx --test scripts/intelligence/domain/gpu/*.test.ts
// Positive: a real CPU reference still, compared with the existing comparator,
// gives an accepted comparison; as a fixture it claims nothing.
// Adversarial: device names that hide a CPU or software path, GPU claims from
// CPU runs, physical claims from fixtures, loosened thresholds and tampered
// records are all refused. No GPU, driver or rented hardware is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { KERNELS, selectBackend, type BackendSelection, type DeviceProbe } from '../../../../native/render/backend';
import { compareStills, DEFAULT_TOLERANCES, type ComparisonRecord } from '../../../../native/render/compare';
import { displayByte } from '../../../../native/render/color';
import { RENDER_DEFAULTS } from '../../../../native/render/raster';
import { renderStill } from '../../../../native/render/still';
import { frozenFixture } from '../../../../native/render/testing/frozen-fixture';
import { buildGpuVisualReceipt, type GpuVisualReceipt, type RenderOutput } from './receipt';
import { classifyDevice } from './classify.mjs';
import { verifyGpuVisualReceipt } from './verify';
import { KERNEL_IDS, realTimestamp, validateGpuVisualReceipt } from './validate.mjs';
import { REQUIRED_NOT_RUN, VISUAL_TOLERANCES } from './tolerances.mjs';

const REV = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const codes = (doc: unknown) => validateGpuVisualReceipt(doc).map((p: { code: string }) => p.code);
const probe = (adapter: string, device: string, driver: string | null): DeviceProbe => async () => ({ state: 'available', value: { adapter, device, driver } });

const TAKE = sha('take'), OUT = sha('output'), REF = sha('reference');
/** A comparison record in the shape compareStills() returns, with stated metric values. Synthetic: no pixels behind it. */
function comparison(values = [1, 0, 0.5], o: { candidate?: string; take?: string } = {}): ComparisonRecord {
  const names = ['silhouette-iou', 'mask-disagreement-outside-edge-band', 'interior-material-mean-abs-levels'] as const;
  const tol = [0.98, 0.001, 2], cmp = ['>=', '<=', '<='] as const;
  const metrics = names.map((name, i) => ({ name, value: values[i], tolerance: tol[i], comparator: cmp[i], pass: cmp[i] === '>=' ? values[i] >= tol[i] : values[i] <= tol[i] }));
  const side = (s: string) => ({ sha256: s, takeDigest: o.take ?? TAKE, camera: 'cam-1@1', width: 320, height: 180, backend: 'x', evidence: 'x' });
  return { schema: 'scenographist.still-comparison/1', status: metrics.every((m) => m.pass) ? 'accepted' : 'rejected', blockers: [], reference: side(REF), candidate: side(o.candidate ?? OUT), decoder: 'synthetic', tolerances: { ...DEFAULT_TOLERANCES }, sampleSet: null, metrics, review: { state: 'pending' } };
}
const PROVENANCE = { runner: 'r', runId: '1', collectedAt: '2026-12-19T10:00:00Z', collector: 'c', authorisedBy: 'a' };
const gpuOutput: RenderOutput = { renderer: 'synthetic-renderer', backendKind: 'gpu', profile: 'preview', width: 320, height: 180, frames: 1, takeDigest: TAKE, camera: 'cam-1@1', sha256: OUT };
const gpuSelection = (adapter: string, device: string, driver: string | null) =>
  selectBackend('gpu', { probe: probe(adapter, device, driver), allowCpuFallback: false, gpuRenderers: ['synthetic-renderer'] });
async function gpuReceipt(adapter: string, device: string, driver: string | null, extra: Partial<Parameters<typeof buildGpuVisualReceipt>[0]> = {}) {
  return buildGpuVisualReceipt({ selection: await gpuSelection(adapter, device, driver), output: gpuOutput, comparison: comparison(), observation: 'fixture', revision: REV, ...extra });
}

test('pinned thresholds and kernels equal native/render, so drift is caught', () => {
  assert.deepEqual(VISUAL_TOLERANCES, DEFAULT_TOLERANCES);
  assert.deepEqual(KERNEL_IDS, KERNELS.map((k) => k.id));
});

test('positive (real render): a CPU reference still compared with itself is accepted, claims nothing, and is recomputed from its bytes', async () => {
  const take = await frozenFixture();
  const still = (seed: number) => renderStill(take.bundle, { takeDigest: take.digest, cameraId: 'cam-1', profile: 'preview', seed }, 'pinned-reference');
  const ref = still(7), cand = still(7);
  const bg = RENDER_DEFAULTS.background.map(displayByte) as [number, number, number];
  const cmp = compareStills({ reference: ref.png, referenceMeta: ref.metadata, candidate: cand.png, candidateMeta: cand.metadata, expectedTakeDigest: take.digest, background: bg });
  // GPU requested, a device is present, but the build has no GPU renderer: fallback to CPU.
  const selection = await selectBackend('gpu', { probe: probe('NVIDIA', 'NVIDIA L4', '550.54.15'), allowCpuFallback: true });
  const m = cand.metadata;
  const r = buildGpuVisualReceipt({
    selection, comparison: cmp, observation: 'fixture', revision: REV,
    output: { renderer: `${m.renderer.name}@${m.renderer.version}`, backendKind: m.backend.kind, cpu: m.backend, profile: m.profile, width: m.width, height: m.height, frames: 1, takeDigest: m.take.takeDigest, camera: `${m.camera.id}@${m.camera.revision}`, sha256: m.output.sha256 },
  });
  assert.deepEqual(validateGpuVisualReceipt(r), []);
  assert.equal(r.comparison?.status, 'accepted');
  assert.equal(r.execution.fallback, true);
  assert.equal(r.device.deviceClass, 'cpu-reference');
  assert.deepEqual(r.claims, { gpuExecution: false, visualParity: false, softwareDeviceEvidence: false, physicalDeviceReported: false, physicalDeviceEvidence: false });
  const trusted = { revision: REV, reference: ref.png, referenceMeta: ref.metadata, candidate: cand.png, candidateMeta: cand.metadata, expectedTakeDigest: take.digest, background: bg };
  const verify = (doc: unknown, t = trusted) => verifyGpuVisualReceipt(doc, t).map((p) => p.code);
  assert.deepEqual(verify(r), []);
  // An invented but in-range, passing metric is invisible to the closed check and caught here.
  const t = clone(r);
  t.comparison!.metrics[2].value = 1.25;
  assert.deepEqual(validateGpuVisualReceipt(t), []);
  assert.ok(verify(t).includes('metric-mismatch'));
  const other = renderStill(take.bundle, { takeDigest: take.digest, cameraId: 'cam-1', profile: 'preview', seed: 8 }, 'pinned-reference');
  assert.ok(verify(r, { ...trusted, candidate: other.png, candidateMeta: other.metadata }).includes('image-mismatch'));
  assert.ok(verify(r, { ...trusted, revision: 'b'.repeat(40) }).includes('revision-mismatch'));
  assert.ok(verify({ ...r, revision: null }).includes('revision-mismatch'));
  const u = clone(r);
  u.checker[0].sha256 = '0'.repeat(64);
  assert.ok(verify(u).includes('checker-mismatch'));
  assert.match(r.execution.reason ?? '', /no GPU renderer/);
});

test('positive (synthetic): a GPU-labelled fixture on named hardware claims nothing at all', async () => {
  const r = await gpuReceipt('NVIDIA', 'NVIDIA L4', '550.54.15');
  assert.deepEqual(validateGpuVisualReceipt(r), []);
  assert.equal(r.device.deviceClass, 'physical');
  assert.equal(r.comparison?.status, 'accepted');
  assert.deepEqual(r.claims, { gpuExecution: false, visualParity: false, softwareDeviceEvidence: false, physicalDeviceReported: false, physicalDeviceEvidence: false });
  assert.ok(r.notRun.some((n) => n.area === 'physical-gpu-execution'));
});

test('positive (synthetic): an observed software Vulkan device gives software-device evidence only', async () => {
  const r = await gpuReceipt('Mesa', 'llvmpipe (LLVM 17.0.6, 256 bits)', 'Mesa 24.0.5', { observation: 'observed', provenance: PROVENANCE });
  assert.deepEqual(validateGpuVisualReceipt(r), []);
  assert.deepEqual(r.claims, { gpuExecution: true, visualParity: true, softwareDeviceEvidence: true, physicalDeviceReported: false, physicalDeviceEvidence: false });
});

test('an observed run on a physical name is only ever reported, and still lists every area as not run', async () => {
  const provenance = { runner: 'authorised-gpu-runner', runId: 'run-1', collectedAt: '2026-12-19T10:00:00Z', collector: 'scripts/intelligence/domain/gpu', authorisedBy: 'owner approval reference' };
  const r = await gpuReceipt('NVIDIA', 'NVIDIA L4', '550.54.15', { observation: 'observed', provenance });
  assert.deepEqual(validateGpuVisualReceipt(r), []);
  assert.equal(r.claims.physicalDeviceReported, true);
  assert.equal(r.claims.physicalDeviceEvidence, false, 'names and provenance strings are not attestation');
  assert.deepEqual(r.notRun.map((n) => n.area).sort(), [...REQUIRED_NOT_RUN].sort());
  const emptied = clone(r);
  emptied.notRun = [];
  assert.equal(codes(emptied).filter((c) => c === 'missing-not-run').length, REQUIRED_NOT_RUN.length);
  const claimed = clone(r);
  (claimed.claims as Record<string, boolean>).physicalDeviceEvidence = true;
  assert.ok(codes(claimed).includes('claim-mismatch'));
  assert.equal(r.releaseAuthorized, false);
  const t = clone(r);
  t.provenance!.authorisedBy = '';
  assert.ok(codes(t).includes('provenance-incomplete'));
  const u = clone(r);
  u.provenance!.collectedAt = '2026-02-30T10:00:00';
  assert.ok(codes(u).includes('provenance-incomplete'));
});

const CLASSES: Array<[string, { executed: string; adapter: string; device: string; driver: string | null }, string]> = [
  ['CPU reference label', { executed: 'gpu', adapter: 'farm', device: 'CPU reference', driver: '1.0' }, 'cpu-reference'],
  ['cpu-reference kebab', { executed: 'gpu', adapter: 'cpu-reference', device: 'x', driver: '1' }, 'cpu-reference'],
  ['executed by the CPU reference', { executed: 'cpu-reference', adapter: 'linux/x64', device: 'AMD EPYC', driver: null }, 'cpu-reference'],
  ['llvmpipe', { executed: 'gpu', adapter: 'Mesa', device: 'llvmpipe (LLVM 15.0.7, 256 bits)', driver: 'Mesa 23.2.1' }, 'software'],
  ['LLVMpipe case', { executed: 'gpu', adapter: 'mesa', device: 'LLVMpipe', driver: '1' }, 'software'],
  ['lavapipe', { executed: 'gpu', adapter: 'Mesa', device: 'lavapipe', driver: '24.0' }, 'software'],
  ['SwiftShader inside ANGLE', { executed: 'gpu', adapter: 'Google Inc. (Google)', device: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', driver: '5.0.0' }, 'software'],
  ['Swift Shader spaced', { executed: 'gpu', adapter: 'Google', device: 'Swift Shader', driver: '5' }, 'software'],
  ['WARP', { executed: 'gpu', adapter: 'Microsoft', device: 'Microsoft Basic Render Driver', driver: '10.0' }, 'software'],
  ['softpipe', { executed: 'gpu', adapter: 'Mesa', device: 'softpipe', driver: '1' }, 'software'],
  ['bare cpu token', { executed: 'gpu', adapter: 'Vulkan', device: 'NVIDIA-like cpu device', driver: '1' }, 'software'],
  ['virgl', { executed: 'gpu', adapter: 'Red Hat', device: 'virgl (NVIDIA GeForce)', driver: '1' }, 'virtual'],
  ['empty names', { executed: 'gpu', adapter: '', device: '', driver: '' }, 'unknown'],
  ['placeholder names', { executed: 'gpu', adapter: 'unknown', device: 'GPU', driver: 'n/a' }, 'unknown'],
  ['vendor without driver', { executed: 'gpu', adapter: 'NVIDIA', device: 'NVIDIA L4', driver: null }, 'unknown'],
  ['no known vendor', { executed: 'gpu', adapter: 'Acme', device: 'Acme Render 9000', driver: '1.2' }, 'unknown'],
  ['NVIDIA', { executed: 'gpu', adapter: 'NVIDIA', device: 'NVIDIA GeForce RTX 4090', driver: '550.54.15' }, 'physical'],
  ['ANGLE over NVIDIA', { executed: 'gpu', adapter: 'Google Inc. (NVIDIA)', device: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)', driver: '31.0.15.4633' }, 'physical'],
  ['AMD', { executed: 'gpu', adapter: 'AMD', device: 'AMD Radeon Pro W7900', driver: '23.40' }, 'physical'],
  ['PoCL naming only the processor', { executed: 'gpu', adapter: 'Portable Computing Language', device: 'pthread-AMD EPYC 7763 64-Core Processor', driver: 'PoCL 3.1' }, 'software'],
  ['PoCL on an Apple processor', { executed: 'gpu', adapter: 'pocl', device: 'pthread-Apple M2', driver: '6.0' }, 'software'],
  ['Xeon', { executed: 'gpu', adapter: 'Intel(R) Corporation', device: 'Intel(R) Xeon(R) Platinum 8370C', driver: '2024.18.12' }, 'software'],
  ['EPYC', { executed: 'gpu', adapter: 'AMD', device: 'AMD EPYC 7763 64-Core Processor', driver: '25.0' }, 'software'],
  ['Ryzen', { executed: 'gpu', adapter: 'AMD', device: 'AMD Ryzen 9 7950X 16-Core Processor', driver: '25.0' }, 'software'],
  ['Core Ultra', { executed: 'gpu', adapter: 'Intel', device: 'Intel(R) Core(TM) Ultra 7 155H', driver: '2024.18' }, 'software'],
  ['processor name that mentions its GPU', { executed: 'gpu', adapter: 'AMD', device: 'AMD Ryzen 7 7840U w/ Radeon 780M Graphics', driver: '25.0.1' }, 'unknown'],
  ['Intel integrated graphics', { executed: 'gpu', adapter: 'Intel', device: 'Mesa Intel(R) UHD Graphics 630 (CFL GT2)', driver: '23.2.1' }, 'physical'],
  ['Intel Arc', { executed: 'gpu', adapter: 'Intel', device: 'Intel(R) Arc(TM) A770 Graphics', driver: '32.0.101' }, 'physical'],
  ['AMD integrated graphics', { executed: 'gpu', adapter: 'AMD', device: 'AMD Radeon 780M (RADV PHOENIX)', driver: '24.0.5' }, 'physical'],
  ['Apple GPU', { executed: 'gpu', adapter: 'Apple', device: 'Apple M2 Pro', driver: 'Metal 3.1' }, 'physical'],
  ['Intel N100', { executed: 'gpu', adapter: 'Intel(R) Corporation', device: 'Intel(R) N100', driver: '2024.18.12' }, 'unknown'],
  ['Intel N97', { executed: 'gpu', adapter: 'Intel', device: 'Intel(R) Processor N97', driver: '2024.18' }, 'unknown'],
  ['Intel Core 7', { executed: 'gpu', adapter: 'Intel', device: 'Intel(R) Core 7 150U', driver: '2024.18' }, 'unknown'],
  ['Intel emulator', { executed: 'gpu', adapter: 'Intel(R) FPGA Emulation Platform for OpenCL(TM)', device: 'Intel(R) FPGA Emulation Device', driver: '2024.18' }, 'software'],
  ['NVIDIA processor', { executed: 'gpu', adapter: 'NVIDIA', device: 'NVIDIA Grace', driver: '1.0' }, 'unknown'],
  ['AMD engineering sample', { executed: 'gpu', adapter: 'AuthenticAMD', device: 'AMD Eng Sample: 100-000000897-03', driver: '25.0' }, 'unknown'],
  ['AMD sample that mentions its GPU', { executed: 'gpu', adapter: 'AMD', device: 'AMD Eng Sample: 100-000000897-03 w/ Radeon Graphics', driver: '25.0' }, 'unknown'],
  ['Qualcomm processor', { executed: 'gpu', adapter: 'Qualcomm', device: 'Snapdragon(R) X Elite - X1E80100 - Qualcomm(R) Oryon(TM)', driver: '1.0' }, 'unknown'],
  ['Apple processor without Metal', { executed: 'gpu', adapter: 'Apple', device: 'Apple M2', driver: '1.2' }, 'unknown'],
  ['vendor name alone', { executed: 'gpu', adapter: 'NVIDIA', device: 'NVIDIA', driver: '550.54' }, 'unknown'],
  ['a GPU named only in the adapter', { executed: 'gpu', adapter: 'NVIDIA GeForce', device: 'NVIDIA Grace', driver: '550.54' }, 'unknown'],
  ['NVIDIA A100', { executed: 'gpu', adapter: 'NVIDIA Corporation', device: 'NVIDIA A100-SXM4-40GB', driver: '550.54.15' }, 'physical'],
  ['NVIDIA H100', { executed: 'gpu', adapter: 'NVIDIA', device: 'NVIDIA H100 80GB HBM3', driver: '550.54.15' }, 'physical'],
  ['NVIDIA A10G', { executed: 'gpu', adapter: 'NVIDIA', device: 'NVIDIA A10G', driver: '550.54.15' }, 'physical'],
  ['vGPU profile', { executed: 'gpu', adapter: 'NVIDIA', device: 'NVIDIA A40-8Q', driver: '550.54.15' }, 'virtual'],
  ['vGPU profile, RTX', { executed: 'gpu', adapter: 'NVIDIA', device: 'NVIDIA RTX6000-Ada-8Q', driver: '550.54.15' }, 'virtual'],
  ['vGPU profile, GRID', { executed: 'gpu', adapter: 'NVIDIA', device: 'GRID V100D-8Q', driver: '550.54.15' }, 'virtual'],
  ['MIG partition', { executed: 'gpu', adapter: 'NVIDIA', device: 'NVIDIA A100-SXM4-40GB MIG 1g.5gb', driver: '550.54.15' }, 'virtual'],
  ['Tesla T4', { executed: 'gpu', adapter: 'NVIDIA', device: 'Tesla T4', driver: '550.54.15' }, 'physical'],
  ['AMD Instinct', { executed: 'gpu', adapter: 'AMD', device: 'AMD Instinct MI300X', driver: '6.2' }, 'physical'],
  ['trade mark sign', { executed: 'gpu', adapter: 'Intel', device: 'Intel® Arc™ A770', driver: '32.0.101' }, 'physical'],
  ['Intel Iris', { executed: 'gpu', adapter: 'Intel', device: 'Intel(R) Iris(R) Xe Graphics', driver: '31.0' }, 'physical'],
  ['Intel data centre GPU', { executed: 'gpu', adapter: 'Intel', device: 'Intel(R) Data Center GPU Flex 170', driver: '24.1' }, 'physical'],
  ['Adreno', { executed: 'gpu', adapter: 'Qualcomm', device: 'Adreno (TM) 740', driver: '512.744' }, 'physical'],
  ['Mali', { executed: 'gpu', adapter: 'ARM', device: 'Mali-G715', driver: '44.1' }, 'physical'],
  ['Apple through ANGLE', { executed: 'gpu', adapter: 'Google Inc. (Apple)', device: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Version 14.5)', driver: '14.5' }, 'physical'],
  ['unrecognised executed kind', { executed: 'npu', adapter: 'NVIDIA', device: 'NVIDIA L4', driver: '550' }, 'unknown'],
];
for (const [name, input, want] of CLASSES)
  test(`classify: ${name} → ${want}`, () => assert.equal(classifyDevice(input).deviceClass, want));

test('adversarial: GPU-labelled runs on CPU or software names never claim physical evidence, even when observed', async () => {
  const provenance = { runner: 'r', runId: '1', collectedAt: '2026-12-19T10:00:00Z', collector: 'c', authorisedBy: 'a' };
  for (const [adapter, device] of [['farm', 'CPU reference'], ['Mesa', 'llvmpipe'], ['Google', 'SwiftShader Device'], ['Red Hat', 'virgl'], ['AMD', 'AMD EPYC 7763 64-Core Processor']]) {
    const r = await gpuReceipt(adapter, device, '1.0', { observation: 'observed', provenance });
    assert.equal(r.claims.physicalDeviceEvidence, false, device);
    assert.deepEqual(validateGpuVisualReceipt(r), [], device);
    const t = clone(r);
    t.claims.physicalDeviceReported = true;
    assert.ok(codes(t).includes('claim-mismatch'), device);
    const u = clone(r);
    u.device.deviceClass = 'physical';
    assert.ok(codes(u).includes('device-class-mismatch'), device);
  }
});

test('adversarial: the builder refuses an output whose backend disagrees with the selection', async () => {
  const cpuSel = await selectBackend('cpu', { allowCpuFallback: false });
  assert.throws(() => buildGpuVisualReceipt({ selection: cpuSel, output: gpuOutput, comparison: null, observation: 'fixture' }), /disagree/);
  const none = await selectBackend('gpu', { allowCpuFallback: false });
  assert.throws(() => buildGpuVisualReceipt({ selection: none, output: gpuOutput, comparison: null, observation: 'fixture' }), /No output can exist/);
});

test('a receipt with no comparison says so and claims no parity', async () => {
  const r = await gpuReceipt('NVIDIA', 'NVIDIA L4', '550.54.15', { comparison: null });
  assert.deepEqual(validateGpuVisualReceipt(r), []);
  assert.equal(r.claims.visualParity, false);
  assert.ok(r.notRun.some((n) => n.area === 'visual-comparison'));
  const t = clone(r);
  t.notRun = t.notRun.filter((n) => n.area !== 'visual-comparison');
  assert.ok(codes(t).includes('missing-not-run'));
});

test('a failing comparison is a valid receipt that claims no parity', async () => {
  const r = await gpuReceipt('NVIDIA', 'NVIDIA L4', '550.54.15', { comparison: comparison([0.9, 0.01, 5]) });
  assert.deepEqual(validateGpuVisualReceipt(r), []);
  assert.equal(r.comparison?.status, 'rejected');
  assert.equal(r.claims.visualParity, false);
});

test('timestamps must be real dates and times with a zone', () => {
  for (const ok of ['2026-12-19T10:00:00Z', '2024-02-29T23:59:59.5+05:30']) assert.equal(realTimestamp(ok), true, ok);
  for (const bad of ['2026-02-30T10:00:00Z', '2026-02-29T10:00:00Z', '2026-13-01T10:00:00Z', '2026-12-19T24:00:00Z', '2026-12-19T10:60:00Z', '2026-12-19T10:00:00', '2026-12-19T10:00:00+99:00', '', null])
    assert.equal(realTimestamp(bad), false, String(bad));
});

const tamper: Record<string, [(r: GpuVisualReceipt) => void, string]> = {
  'loosened threshold in the record': [(r) => { r.comparison!.tolerances.silhouetteIoU = 0.9; }, 'tolerance-changed'],
  'loosened threshold on a metric': [(r) => { r.comparison!.metrics[2].tolerance = 10; }, 'tolerance-changed'],
  'metric pass flipped': [(r) => { r.comparison!.metrics[0].value = 0.5; }, 'metric-pass-mismatch'],
  'accepted over a failing metric': [(r) => { const m = r.comparison!.metrics[1]; m.value = 0.5; m.pass = false; }, 'status-mismatch'],
  'metric removed': [(r) => { r.comparison!.metrics.pop(); }, 'metric-set'],
  'non-finite metric': [(r) => { r.comparison!.metrics[2].value = Number.NaN; r.comparison!.metrics[2].pass = false; r.comparison!.status = 'rejected'; r.claims.visualParity = false; }, 'non-finite-metric'],
  'overlap above 1': [(r) => { r.comparison!.metrics[0].value = 2; }, 'metric-range'],
  'negative disagreement': [(r) => { r.comparison!.metrics[1].value = -1; }, 'metric-range'],
  'negative colour error': [(r) => { r.comparison!.metrics[2].value = -5; }, 'metric-range'],
  'colour error above 255': [(r) => { const m = r.comparison!.metrics[2]; m.value = 256; m.pass = false; r.comparison!.status = 'rejected'; }, 'metric-range'],
  'fixture claims GPU execution': [(r) => { r.claims.gpuExecution = true; }, 'claim-mismatch'],
  'fixture claims visual parity': [(r) => { r.claims.visualParity = true; }, 'claim-mismatch'],
  'candidate is not the workload output': [(r) => { r.comparison!.candidateSha256 = REF; }, 'candidate-not-workload-output'],
  'comparison from another take': [(r) => { r.comparison!.referenceTakeDigest = sha('other'); }, 'take-digest-mismatch'],
  'blocked with metrics': [(r) => { r.comparison!.blockers = ['camera differs']; }, 'status-mismatch'],
  'parity claimed over a rejection': [(r) => { r.comparison!.metrics[0].value = 0.5; r.comparison!.metrics[0].pass = false; r.comparison!.status = 'rejected'; r.claims.visualParity = true; }, 'claim-mismatch'],
  'kernel dropped': [(r) => { r.workload.kernels = r.workload.kernels.slice(1); }, 'kernel-set'],
  'kernel invented': [(r) => { (r.workload.kernels as string[]).push('ray-trace'); }, 'kernel-set'],
  'fixture carries provenance': [(r) => { (r as Record<string, unknown>).provenance = { runner: 'x' }; }, 'fixture-with-provenance'],
  'observed without provenance': [(r) => { (r as Record<string, unknown>).observation = 'observed'; }, 'not-object'],
  'physical claimed from a fixture': [(r) => { r.claims.physicalDeviceReported = true; }, 'claim-mismatch'],
  'release authorised': [(r) => { (r as Record<string, unknown>).releaseAuthorized = true; }, 'release-authorised'],
  'device not marked self-reported': [(r) => { (r.device as Record<string, unknown>).selfReported = false; }, 'device-not-self-reported'],
  'renamed device after classification': [(r) => { r.device.device = 'llvmpipe'; }, 'device-class-mismatch'],
  'reasons that do not follow from the names': [(r) => { r.device.reasons = ['hardware-vendor-and-driver-reported', 'attested']; }, 'device-reasons-mismatch'],
  'CPU run labelled gpu': [(r) => { r.execution.executed = 'cpu-reference'; }, 'cpu-labelled-gpu'],
  'GPU run without a renderer': [(r) => { r.execution.renderer = ''; }, 'gpu-without-renderer'],
  'not-run area dropped': [(r) => { r.notRun = r.notRun.slice(1); }, 'missing-not-run'],
  'unknown field': [(r) => { (r as Record<string, unknown>).fps = 60; }, 'unknown-field'],
  'bad output digest': [(r) => { r.workload.outputSha256 = 'abc'; }, 'bad-digest'],
  'zero frames': [(r) => { r.workload.frames = 0; }, 'bad-workload'],
  'short revision': [(r) => { r.revision = '9f0cde6'; }, 'bad-revision'],
};
for (const [name, [mutate, code]] of Object.entries(tamper))
  test(`adversarial receipt: ${name} is refused (${code})`, async () => {
    const r = clone(await gpuReceipt('NVIDIA', 'NVIDIA L4', '550.54.15'));
    mutate(r);
    assert.ok(codes(r).includes(code), `expected ${code}; got ${codes(r).join(', ') || 'none'}`);
  });
