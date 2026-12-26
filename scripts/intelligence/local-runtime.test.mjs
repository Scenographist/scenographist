// SCENO-INT-34 (#614) local inference runtime abstraction: deterministic fixtures.
// Byte counts and rates below are computed by hand in the comments, not by the module.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RuntimeRefused, checkInstalled, discoverHardware, endpointProblem, fitBudget, fixtureAdapter, memoryEstimate, parseGpuCsv, runBenchmark, runPlan, validateRegistry,
} from './local-runtime.mjs';
import { digest, score } from './sealed-eval.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const dir = here('./fixtures/local-runtime/');
const evalDir = here('./fixtures/sealed-eval/');
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const registry = () => json(dir + 'registry.json');
const suite = () => json(evalDir + 'suite.json');
const plan = () => json(evalDir + 'plan.json');
const GiB = 1024 ** 3, MiB = 1024 ** 2;
const probe = { cpus: () => Array.from({ length: 4 }, () => ({ model: 'Fixture CPU' })), totalmem: () => 16 * GiB, freemem: () => 8 * GiB, platform: () => 'linux', arch: () => 'x64' };
const hardware = () => discoverHardware({ probe, gpuCsv: readFileSync(dir + 'gpu.csv', 'utf8') });
const fakeClock = () => { let t = 0; return { now: () => t, advance: (ms) => { t += ms; } }; };
const refused = async (fn, pattern) => assert.rejects(fn, (e) => e instanceof RuntimeRefused && e.problems.some((p) => pattern.test(p)), `expected refusal matching ${pattern}`);
// The fixture model answers the #609 suite correctly.
const ANSWERS = Object.fromEntries(suite().tasks.map((t, i) => [t.prompt, ['shared/playback/ticks.ts', 'shared/playback/score.ts\nshared/playback/engine.ts', '705600000'][i]]));

test('only local endpoints are accepted; host names, remote hosts and credentials are refused', () => {
  for (const ok of ['inproc:fixture', 'unix:/run/llm.sock', 'http://127.0.0.1:8080', 'http://[::1]:11434']) assert.equal(endpointProblem(ok), null, ok);
  const bad = {
    'http://localhost:11434': /not a loopback IP literal/, 'http://10.0.0.5:8080': /not a loopback IP literal/, 'http://127.0.0.1.nip.io:80': /not a loopback IP literal/,
    'https://127.0.0.1:443': /protocol https: is not allowed/, 'http://user:pw@127.0.0.1:80': /credentials/, 'http://127.0.0.1': /explicit port/,
    'unix:relative.sock': /absolute/, 'ftp://127.0.0.1:21': /protocol/, 'inproc:../x': /inproc name must be plain/, 'localhost:8080': /protocol|not a URL/,
  };
  for (const [e, re] of Object.entries(bad)) assert.match(endpointProblem(e) ?? '', re, e);
});

test('hardware discovery reads node:os and a saved GPU listing; the fingerprint ignores free memory', () => {
  const hw = hardware();
  assert.deepEqual([hw.cpu, hw.memory.totalBytes, hw.platform, hw.arch, hw.problems], [{ model: 'Fixture CPU', cores: 4 }, 17_179_869_184, 'linux', 'x64', []]);
  assert.deepEqual(hw.gpus, [{ index: 0, name: 'Fixture GPU A', memoryBytes: 24576 * MiB }, { index: 1, name: 'Fixture GPU B', memoryBytes: 8192 * MiB }]);
  const busier = discoverHardware({ probe: { ...probe, freemem: () => 1 * GiB }, gpuCsv: readFileSync(dir + 'gpu.csv', 'utf8') });
  assert.equal(busier.fingerprint, hw.fingerprint);
  assert.notEqual(discoverHardware({ probe }).fingerprint, hw.fingerprint); // no GPUs listed: different machine profile
  assert.ok(discoverHardware().cpu.cores >= 1); // the real node:os probe works here
});

test('GPU listings are parsed with bounds, never executed', () => {
  assert.deepEqual(parseGpuCsv('GPU X, lots').problems, ['GPU line 1 is not "name, MiB"']);
  assert.deepEqual(parseGpuCsv(Array(17).fill('G, 1').join('\n')).problems, ['more than 16 GPU lines']);
  assert.deepEqual(parseGpuCsv(`${'x'.repeat(300)}, 1`).problems, ['GPU line 1 is not "name, MiB"']);
});

test('memory estimate for a 7B q4_0 model at 4096 context, by hand', () => {
  // weights 7e9 × 4.5 / 8 = 3,937,500,000; KV 2 × 32 × 4096 × 8 × 128 × 2 = 536,870,912; overhead 512 MiB = 536,870,912.
  const est = memoryEstimate({ parameters: 7e9, quantization: 'q4_0', layers: 32, kvHeads: 8, headDim: 128, context: 4096 });
  assert.deepEqual(est, { weightsBytes: 3_937_500_000, kvCacheBytes: 536_870_912, overheadBytes: 536_870_912, totalBytes: 5_011_241_824 });
  assert.equal(memoryEstimate({ parameters: 7e9, quantization: 'q8_0', layers: 32, kvHeads: 8, headDim: 128, context: 4096 }).weightsBytes, 7_437_500_000);
  assert.equal(memoryEstimate({ parameters: 1, quantization: 'q8_0', layers: 1, kvHeads: 1, headDim: 1, context: 1, fileBytes: 3 * 2 ** 30 }).weightsBytes, 3 * 2 ** 30, 'the file counts when it is larger than declared');
  assert.equal(memoryEstimate({ parameters: 7e9, quantization: 'q8_0', layers: 32, kvHeads: 8, headDim: 128, context: 4096, fileBytes: 1 }).weightsBytes, 7_437_500_000);
  assert.throws(() => memoryEstimate({ parameters: 7e9, quantization: 'q4_k_m', layers: 32, kvHeads: 8, headDim: 128, context: 4096 }), /unknown quantization/);
  assert.throws(() => memoryEstimate({ parameters: 7e9, quantization: 'q4_0', layers: 32, kvHeads: 8, headDim: 128, context: 0 }), /context/);
});

test('the budget keeps a 20% reserve and names what does not fit', () => {
  const hw = hardware();
  const q4 = memoryEstimate({ parameters: 7e9, quantization: 'q4_0', layers: 32, kvHeads: 8, headDim: 128, context: 4096 });
  const f16 = memoryEstimate({ parameters: 7e9, quantization: 'f16', layers: 32, kvHeads: 8, headDim: 128, context: 4096 });
  // GPU B: 8192 MiB × 0.8 = 6,871,947,673 bytes. f16 total 14e9 + 2 × 536,870,912 = 15,073,741,824.
  assert.deepEqual(fitBudget(q4, hw, { device: 'gpu:1' }), { fits: true, device: 'gpu:1', availableBytes: 6_871_947_673, requiredBytes: 5_011_241_824, headroomBytes: 1_860_705_849, reason: null });
  assert.equal(fitBudget(f16, hw, { device: 'gpu:1' }).reason, 'needs 15073741824 bytes; Fixture GPU B offers 6871947673 after a 20% reserve');
  assert.equal(fitBudget(f16, hw, { device: 'gpu:0' }).fits, true); // 24576 MiB × 0.8 = 20,615,843,020
  assert.equal(fitBudget(q4, hw, { device: 'cpu' }).availableBytes, 13_743_895_347); // 16 GiB × 0.8
  assert.deepEqual(fitBudget(q4, hw, { device: 'gpu:7' }), { fits: false, device: 'gpu:7', reason: 'device gpu:7 was not discovered' });
});

test('the registry is closed: no URL or download fields, known formats only, admission pending', () => {
  assert.deepEqual(validateRegistry(registry()), []);
  const r = registry(), m = r.models[1];
  const with_ = (patch) => ({ ...r, models: [r.models[0], { ...m, ...patch }] });
  assert.match(validateRegistry(with_({ url: 'https://example.invalid/model.gguf' })).join(), /no URL or download fields/);
  assert.match(validateRegistry(with_({ weights: { ...m.weights, url: 'https://x' } })).join(), /weights need/);
  assert.match(validateRegistry(with_({ quantization: 'q4_k_m' })).join(), /not a known block format/);
  assert.match(validateRegistry(with_({ weights: { ...m.weights, path: '../outside.gguf' } })).join(), /plain relative path/);
  assert.match(validateRegistry(with_({ admission: { generation: 'gen-1', status: 'admitted' } })).join(), /until SCENO-INT-24 lands/);
  assert.match(validateRegistry(with_({ id: 'fixture-echo' })).join(), /id missing or repeated/);
});

test('installed state is checked locally: absent weights are not fetched; tampering and symlinks are caught', async () => {
  assert.deepEqual(await checkInstalled(registry(), dir), [{ id: 'fixture-echo', state: 'installed' }, { id: 'example-7b-q4_0', state: 'not-installed' }]);
  const tmp = mkdtempSync(join(tmpdir(), 'int34-'));
  try {
    mkdirSync(join(tmp, 'weights'));
    writeFileSync(join(tmp, 'weights/fixture-echo.bin'), 'fixture weights: nonE');
    const only = { ...registry(), models: [registry().models[0]] };
    assert.deepEqual(await checkInstalled(only, tmp), [{ id: 'fixture-echo', state: 'digest-mismatch' }]);
    writeFileSync(join(tmp, 'weights/fixture-echo.bin'), 'short');
    assert.deepEqual(await checkInstalled(only, tmp), [{ id: 'fixture-echo', state: 'size-mismatch', bytes: 5 }]);
    rmSync(join(tmp, 'weights/fixture-echo.bin'));
    symlinkSync(join(dir, 'weights/fixture-echo.bin'), join(tmp, 'weights/fixture-echo.bin'));
    assert.deepEqual(await checkInstalled(only, tmp), [{ id: 'fixture-echo', state: 'unsafe', reason: 'weights path is not a regular file' }]);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('the metered runner produces a #609 run that the independent scorer accepts', async () => {
  const clock = fakeClock();
  const run = await runPlan({ adapter: fixtureAdapter({ answers: ANSWERS, clock, latencyMs: () => 1200 }), registry: registry(), plan: plan(), suite: suite(), producedBy: 'runner-local-1', clock });
  assert.equal(run.planDigest, digest(plan()));
  assert.deepEqual(run.results.map((r) => [r.taskId, r.usage]), [
    ['t1', { outputTokens: 1, wallMs: 1200, toolCalls: 0 }], ['t2', { outputTokens: 2, wallMs: 1200, toolCalls: 0 }], ['t3', { outputTokens: 1, wallMs: 1200, toolCalls: 0 }],
  ]);
  const receipt = score({ suite: suite(), oracle: json(evalDir + 'oracle.json'), plan: plan(), run, scorer: 'scorer-independent-1' });
  assert.deepEqual([receipt.passed, receipt.total], [3, 3]);
});

test('wall time is the runner\'s measurement: a slow adapter exceeds the budget whatever it reports', async () => {
  const clock = fakeClock();
  const run = await runPlan({ adapter: fixtureAdapter({ answers: ANSWERS, clock, latencyMs: () => 45_000 }), registry: registry(), plan: plan(), suite: suite(), producedBy: 'runner-local-1', clock });
  const receipt = score({ suite: suite(), oracle: json(evalDir + 'oracle.json'), plan: plan(), run, scorer: 'scorer-independent-1' });
  assert.deepEqual(receipt.tasks.map((t) => t.verdict), ['budget-exceeded', 'budget-exceeded', 'budget-exceeded']); // 45,000 ms > 30,000 ms
});

test('the runner refuses a remote endpoint, a different model or runtime, and any non-fixture model', async () => {
  const base = { registry: registry(), suite: suite(), producedBy: 'runner-local-1' };
  const remote = { ...fixtureAdapter({ answers: ANSWERS }), info: () => ({ name: 'fixture-runtime', version: '1', endpoint: 'http://localhost:11434' }) };
  await refused(() => runPlan({ ...base, adapter: remote, plan: plan() }), /runtime endpoint: host localhost is not a loopback IP literal/);
  await refused(() => runPlan({ ...base, adapter: fixtureAdapter(), plan: { ...plan(), model: { ...plan().model, digest: 'f'.repeat(64) } } }), /not a registry entry/);
  await refused(() => runPlan({ ...base, adapter: fixtureAdapter(), plan: { ...plan(), runtime: { name: 'fixture-runtime', version: '2' } } }), /is not the adapter fixture-runtime 1/);
  const real = registry().models[1];
  await refused(() => runPlan({ ...base, adapter: fixtureAdapter(), plan: { ...plan(), model: { id: real.id, digest: real.weights.sha256, generation: null } } }), /no approved generation \(SCENO-INT-24\)/);
});

test('benchmark protocol: warmup discarded, outputs repeat exactly, rates summarised by hand', async () => {
  const clock = fakeClock();
  let calls = 0;
  const ms = { [suite().tasks[0].prompt]: 100, [suite().tasks[1].prompt]: 200, [suite().tasks[2].prompt]: 50 };
  const adapter = fixtureAdapter({ answers: ANSWERS, clock, latencyMs: (p) => { calls++; return ms[p]; } });
  const bplan = { schema: 'sceno.intelligence.local-runtime/v1', kind: 'benchmark-plan', modelId: 'fixture-echo', modelDigest: plan().model.digest, runtime: { name: 'fixture-runtime', version: '1' },
    hardwareFingerprint: hardware().fingerprint, promptsDigest: digest(suite()), seed: 42, temperature: 0, maxTokens: 16, warmup: 1, repetitions: 3 };
  const result = await runBenchmark({ plan: bplan, adapter, registry: registry(), suite: suite(), hardware: hardware(), clock });
  assert.equal(calls, 12); // (1 warmup + 3) × 3 prompts
  assert.equal(result.samples.length, 9);
  // tokens/s: t1 1/0.1 = 10, t2 2/0.2 = 10, t3 1/0.05 = 20, three times each → median 10, p90 (nearest rank 9 of 9) 20; wall median 100 ms.
  assert.deepEqual(result.summary, { tokensPerSecondMedian: 10, tokensPerSecondP90: 20, wallMsMedian: 100 });
  assert.deepEqual([result.deterministic, result.evidence], [true, 'fixture']);
  // Refusals: other hardware, sampling, too few repetitions.
  await refused(() => runBenchmark({ plan: { ...bplan, hardwareFingerprint: '0'.repeat(64) }, adapter, registry: registry(), suite: suite(), hardware: hardware(), clock }), /different hardware/);
  await refused(() => runBenchmark({ plan: { ...bplan, temperature: 0.7 }, adapter, registry: registry(), suite: suite(), hardware: hardware(), clock }), /temperature must be 0/);
  await refused(() => runBenchmark({ plan: { ...bplan, repetitions: 1 }, adapter, registry: registry(), suite: suite(), hardware: hardware(), clock }), /repetitions/);
});

test('a benchmark ends a stalled answer and refuses an impossible one', async () => {
  const bplan = { schema: 'sceno.intelligence.local-runtime/v1', kind: 'benchmark-plan', modelId: 'fixture-echo', modelDigest: plan().model.digest, runtime: { name: 'fixture-runtime', version: '1' },
    hardwareFingerprint: hardware().fingerprint, promptsDigest: digest(suite()), seed: 42, temperature: 0, maxTokens: 2, warmup: 0, repetitions: 2 };
  const run = (generate) => runBenchmark({ plan: bplan, adapter: { ...fixtureAdapter(), async load() {}, generate }, registry: registry(), suite: suite(), hardware: hardware(), clock: fakeClock(), maxWallMs: 50 });
  let ended = false;
  await refused(() => run(({ signal }) => new Promise(() => { signal.addEventListener('abort', () => { ended = true; }); })), /wall deadline/);
  assert.equal(ended, true);
  for (const out of [{ text: 'a', outputTokens: 3 }, { text: 'a', outputTokens: -1 }, { text: 1, outputTokens: 1 }, null]) await refused(() => run(async () => out), /invalid adapter output/);
});

test('a runtime whose outputs drift between repetitions is reported as non-deterministic', async () => {
  let n = 0;
  const drifting = { ...fixtureAdapter(), async load() {}, async generate() { n++; return { text: `answer ${n}`, outputTokens: 2 }; } };
  const bplan = { schema: 'sceno.intelligence.local-runtime/v1', kind: 'benchmark-plan', modelId: 'fixture-echo', modelDigest: plan().model.digest, runtime: { name: 'fixture-runtime', version: '1' },
    hardwareFingerprint: hardware().fingerprint, promptsDigest: digest(suite()), seed: 42, temperature: 0, maxTokens: 16, warmup: 0, repetitions: 2 };
  const result = await runBenchmark({ plan: bplan, adapter: drifting, registry: registry(), suite: suite(), hardware: hardware(), clock: fakeClock() });
  assert.deepEqual([result.deterministic, result.nondeterministic], [false, ['t1', 't2', 't3']]);
});

test('CLI exit codes', () => {
  const cli = (...a) => spawnSync(process.execPath, [here('./local-runtime.mjs'), ...a], { encoding: 'utf8' });
  assert.equal(cli('discover', '--gpu-csv', dir + 'gpu.csv').status, 0);
  assert.equal(cli('check-registry', '--registry', dir + 'registry.json', '--root', dir).status, 1); // example model is not installed
  const fit = cli('fit', '--registry', dir + 'registry.json', '--model', 'example-7b-q4_0', '--context', '4096', '--device', 'gpu:0', '--gpu-csv', dir + 'gpu.csv');
  assert.equal(fit.status, 0);
  assert.equal(JSON.parse(fit.stdout).estimate.totalBytes, 5_011_241_824);
  assert.equal(cli('fit', '--registry', dir + 'registry.json', '--model', 'example-7b-q4_0', '--device', 'gpu:5', '--gpu-csv', dir + 'gpu.csv').status, 1);
  assert.equal(cli('fit', '--registry', dir + 'registry.json', '--model', 'example-7b-q4_0', '--context', '99999').status, 2);
  const tmp = mkdtempSync(join(tmpdir(), 'int34-cli-'));
  try {
    copyFileSync(dir + 'registry.json', join(tmp, 'r.json'));
    writeFileSync(join(tmp, 'bad.json'), JSON.stringify({ ...registry(), extra: 1 }));
    assert.equal(cli('check-registry', '--registry', join(tmp, 'bad.json'), '--root', dir).status, 2);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
