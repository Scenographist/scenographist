#!/usr/bin/env node
// Local inference runtime abstraction (SCENO-INT-34, #614).
//
// A local-only adapter contract, hardware discovery, a memory budget, a closed
// model registry of local files, quantization formats and a reproducible
// benchmark protocol. Nothing here downloads, acquires or trains a model: the
// registry has no URL fields, an absent weights file is "not-installed", and a
// real (non-fixture) model cannot be loaded until SCENO-INT-24 (#604) supplies
// an approved generation. The only runnable model is the in-process fixture.
//
// Runs produced here are SCENO-INT-29 (#609) `run` documents: the runner checks
// that the plan's model digest and runtime identity are the loaded ones, and
// meters wall time itself instead of trusting the adapter.
//
// Schema sceno.intelligence.local-runtime/v1, provisional until #583.
//
// Usage:
//   node scripts/intelligence/local-runtime.mjs discover [--gpu-csv file]
//   node scripts/intelligence/local-runtime.mjs check-registry --registry r.json --root dir
//   node scripts/intelligence/local-runtime.mjs fit --registry r.json --model id --context n [--device cpu|gpu:0] [--gpu-csv file]
// The GPU listing is text an operator saved from
//   nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits
// This module never runs that command.
// Exit: 0 ok / fits / installed; 1 does not fit, not installed or refused; 2 unusable input.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LIMITS as EVAL_LIMITS, SCHEMA as EVAL_SCHEMA, digest, validatePlan, validateRun, validateSuite } from './sealed-eval.mjs';

export const SCHEMA = 'sceno.intelligence.local-runtime/v1';
/** Bits per weight of whole block formats. Mixed variants (GGUF _K_M, _K_S) vary per file and are not estimated. */
export const QUANT = Object.freeze({ f32: 32, f16: 16, bf16: 16, q8_0: 8.5, q6_k: 6.5625, q5_k: 5.5, q4_k: 4.5, q4_0: 4.5 });
export const FORMATS = ['gguf', 'safetensors', 'fixture'];
export const LIMITS = { models: 256, gpus: 16, gpuLine: 256, path: 512 };
const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9._@+-]{1,128}$/;
const SPDX = /^[A-Za-z0-9.+-]{1,64}$/;
const MiB = 1024 * 1024;

function closed(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const k = Object.keys(obj);
  return k.length === keys.length && keys.every((key) => k.includes(key));
}
const posInt = (n) => Number.isSafeInteger(n) && n > 0;
export const safePath = (p) => typeof p === 'string' && p.length > 0 && p.length <= LIMITS.path && p.split('/').every((s) => SEGMENT.test(s));

// ---- Local-only endpoints --------------------------------------------------

/**
 * Null when the endpoint is local: in-process, a unix socket path, or HTTP on a
 * loopback IP literal. Host names (even "localhost") are refused because name
 * resolution can point elsewhere.
 */
export function endpointProblem(endpoint) {
  if (typeof endpoint !== 'string') return 'endpoint must be a string';
  if (endpoint.startsWith('inproc:')) return /^inproc:(?!\.{1,2}$)[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/.test(endpoint) ? null : 'inproc name must be plain (letters, digits, . _ -)';
  if (endpoint.startsWith('unix:')) return /^unix:\/[A-Za-z0-9._\/-]{1,200}$/.test(endpoint) && safePath(endpoint.slice('unix:/'.length)) ? null : 'unix socket path must be absolute and plain';
  let url;
  try { url = new URL(endpoint); } catch { return 'endpoint is not a URL, unix: path or inproc: name'; }
  if (url.protocol !== 'http:') return `protocol ${url.protocol} is not allowed; local runtimes use http on loopback`;
  if (url.search || url.hash) return 'endpoint queries and fragments are not allowed';
  if (url.username || url.password) return 'credentials in the endpoint are not allowed';
  if (url.hostname !== '127.0.0.1' && url.hostname !== '[::1]') return `host ${url.hostname} is not a loopback IP literal`;
  if (!url.port) return 'a loopback endpoint needs an explicit port';
  return null;
}

// ---- Hardware --------------------------------------------------------------

/** Parse saved `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits` text (MiB). */
export function parseGpuCsv(text) {
  const gpus = [], problems = [];
  const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > LIMITS.gpus) return { gpus: [], problems: [`more than ${LIMITS.gpus} GPU lines`] };
  lines.forEach((line, i) => {
    const m = line.length <= LIMITS.gpuLine && /^([^,]{1,128}),\s*(\d{1,9})$/.exec(line);
    if (!m || !posInt(Number(m[2]) * MiB)) problems.push(`GPU line ${i + 1} is not "name, MiB"`);
    else gpus.push({ index: gpus.length, name: m[1].trim(), memoryBytes: Number(m[2]) * MiB });
  });
  return { gpus, problems };
}

/** What this machine offers. `probe` replaces node:os in tests. Free memory is reported but not fingerprinted. */
export function discoverHardware({ probe = os, gpuCsv = '' } = {}) {
  const cpus = probe.cpus();
  const { gpus, problems } = parseGpuCsv(gpuCsv);
  const stable = { platform: probe.platform(), arch: probe.arch(), cpu: { model: cpus[0]?.model ?? 'unknown', cores: cpus.length }, memory: { totalBytes: probe.totalmem() }, gpus };
  return { schema: SCHEMA, kind: 'hardware', ...stable, freeBytes: probe.freemem(), fingerprint: digest(stable), problems };
}

// ---- Memory budget ---------------------------------------------------------

/**
 * Bytes to hold a model: weights (parameters × bits per weight / 8) plus the KV
 * cache (2 × layers × context × kvHeads × headDim × bytes per element) plus a
 * declared runtime overhead. A weights file larger than the declared size counts in full.
 */
export function memoryEstimate({ parameters, quantization, layers, kvHeads, headDim, context, kvBytesPerElement = 2, overheadBytes = 512 * MiB, fileBytes = 0 }) {
  if (!Object.hasOwn(QUANT, quantization)) throw new RangeError(`unknown quantization ${quantization}`);
  for (const [k, v] of Object.entries({ parameters, layers, kvHeads, headDim, context, kvBytesPerElement })) if (!posInt(v)) throw new RangeError(`${k} must be a positive integer`);
  if (!Number.isSafeInteger(overheadBytes) || overheadBytes < 0) throw new RangeError('overheadBytes');
  if (!Number.isSafeInteger(fileBytes) || fileBytes < 0) throw new RangeError('fileBytes');
  const declared = (BigInt(parameters) * BigInt(QUANT[quantization] * 16) + 127n) / 128n;
  const weights = declared > BigInt(fileBytes) ? declared : BigInt(fileBytes);
  const cache = 2n * BigInt(layers) * BigInt(context) * BigInt(kvHeads) * BigInt(headDim) * BigInt(kvBytesPerElement);
  const total = weights + cache + BigInt(overheadBytes);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('memory estimate exceeds safe integer precision');
  return { weightsBytes: Number(weights), kvCacheBytes: Number(cache), overheadBytes, totalBytes: Number(total) };
}

/** Whether an estimate fits on a device, keeping `reserve` (a fraction) for the OS and other work. Uses total, not free, memory so the answer is reproducible. */
export function fitBudget(estimate, hardware, { device = 'cpu', reserve = 0.2 } = {}) {
  let capacity, name;
  if (device === 'cpu') { capacity = hardware.memory.totalBytes; name = 'system memory'; }
  else {
    const m = /^gpu:(\d{1,2})$/.exec(device);
    const gpu = m && hardware.gpus.find((g) => g.index === Number(m[1]));
    if (!gpu) return { fits: false, device, reason: `device ${device} was not discovered` };
    capacity = gpu.memoryBytes; name = gpu.name;
  }
  if (!(reserve >= 0 && reserve < 1)) throw new RangeError('reserve must be in [0, 1)');
  if (!posInt(capacity) || !posInt(estimate?.totalBytes)) throw new RangeError('invalid estimated or device bytes');
  const availableBytes = Math.floor(capacity * (1 - reserve));
  const fits = estimate.totalBytes <= availableBytes;
  return { fits, device, availableBytes, requiredBytes: estimate.totalBytes, headroomBytes: availableBytes - estimate.totalBytes,
    reason: fits ? null : `needs ${estimate.totalBytes} bytes; ${name} offers ${availableBytes} after a ${Math.round(reserve * 100)}% reserve` };
}

// ---- Registry --------------------------------------------------------------

const MODEL_KEYS = ['id', 'family', 'parameters', 'quantization', 'format', 'weights', 'license', 'architecture', 'admission'];
/** Problems with a registry. Closed: there is no URL, source or download field, so a registry cannot ask for acquisition. */
export function validateRegistry(r) {
  if (!closed(r, ['schema', 'kind', 'models'])) return ['registry: fields are not exactly the registry/v1 fields'];
  const e = [];
  if (r.schema !== SCHEMA || r.kind !== 'registry') e.push('registry: schema or kind');
  if (!Array.isArray(r.models) || r.models.length > LIMITS.models) return [...e, 'registry: models'];
  const ids = new Set();
  r.models.forEach((m, i) => {
    const at = `model ${m?.id ?? i + 1}`;
    if (!closed(m, MODEL_KEYS)) return e.push(`${at}: fields are not exactly the model fields (no URL or download fields are allowed)`);
    if (!ID.test(m.id) || ids.has(m.id)) e.push(`${at}: id missing or repeated`);
    ids.add(m.id);
    if (!ID.test(m.family ?? '')) e.push(`${at}: family`);
    if (!posInt(m.parameters)) e.push(`${at}: parameters`);
    if (!Object.hasOwn(QUANT, m.quantization)) e.push(`${at}: quantization ${m.quantization} is not a known block format`);
    if (!FORMATS.includes(m.format)) e.push(`${at}: format`);
    if (!closed(m.weights, ['path', 'bytes', 'sha256']) || !safePath(m.weights.path) || !posInt(m.weights.bytes) || !HEX64.test(m.weights.sha256 ?? '')) e.push(`${at}: weights need a plain relative path, size and SHA-256`);
    if (!closed(m.license, ['spdx', 'reviewedBy']) || !SPDX.test(m.license.spdx ?? '') || !(m.license.reviewedBy === null || ID.test(m.license.reviewedBy))) e.push(`${at}: license`);
    const a = m.architecture;
    if (!closed(a, ['layers', 'kvHeads', 'headDim', 'contextMax']) || ![a.layers, a.kvHeads, a.headDim, a.contextMax].every(posInt)) e.push(`${at}: architecture`);
    // SCENO-INT-24 has no approved generation yet, so the only admission is pending.
    if (!closed(m.admission, ['generation', 'status']) || m.admission.generation !== null || m.admission.status !== 'pending') e.push(`${at}: admission must be {generation: null, status: "pending"} until SCENO-INT-24 lands`);
  });
  return e;
}

/** Inspect local bytes in a caller-owned model directory without following registry links. */
export async function checkInstalled(registry, rootDir) {
  const problems = validateRegistry(registry);
  if (problems.length) throw new RuntimeRefused(problems);
  const root = await realpath(rootDir);
  const out = [];
  for (const m of registry.models) {
    let path = root;
    let result = null;
    let handle;
    try {
      for (const part of m.weights.path.split('/')) {
        path = join(path, part);
        if ((await lstat(path)).isSymbolicLink()) {
          result = { state: 'unsafe', reason: 'weights path is not a regular file' };
          break;
        }
      }
      if (!result && await realpath(path) !== path) result = { state: 'unsafe', reason: 'weights path is not a regular file' };
      if (!result && !(await lstat(path)).isFile()) result = { state: 'unsafe', reason: 'weights path is not a regular file' };
      if (!result) {
        handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const stat = await handle.stat();
        if (!stat.isFile()) result = { state: 'unsafe', reason: 'weights path is not a regular file' };
        else if (stat.size !== m.weights.bytes) result = { state: 'size-mismatch', bytes: stat.size };
        else {
          const hash = createHash('sha256');
          let read = 0;
          for await (const chunk of handle.createReadStream({ autoClose: false, end: stat.size - 1 })) {
            read += chunk.length;
            hash.update(chunk);
          }
          const latest = await handle.stat();
          result = { state: read === stat.size && latest.size === stat.size && latest.mtimeMs === stat.mtimeMs &&
            hash.digest('hex') === m.weights.sha256 ? 'installed' : 'digest-mismatch' };
        }
      }
    } catch (error) {
      result = error.code === 'ENOENT' ? { state: 'not-installed' } : { state: 'unsafe', reason: 'weights path is not a regular file' };
    } finally {
      await handle?.close();
    }
    out.push({ id: m.id, ...result });
  }
  return out;
}

// ---- Adapters and the metered runner ---------------------------------------

/**
 * A deterministic in-process model for tests: a fixed table of answers keyed by
 * prompt, else a hex string derived from (prompt, seed). Tokens are
 * whitespace-separated words. `latencyMs` advances an injected clock.
 */
export function fixtureAdapter({ answers = {}, respond = null, latencyMs = () => 5, clock } = {}) {
  let loaded = null;
  return {
    info: () => ({ name: 'fixture-runtime', version: '1', endpoint: 'inproc:fixture' }),
    async load(model) { if (model.format !== 'fixture') throw new Error('The fixture runtime only loads fixture models'); loaded = model.id; },
    async generate({ prompt, seed, maxTokens, temperature, assistance = null }) {
      if (!loaded) throw new Error('No model loaded');
      if (temperature !== 0) throw new Error('The fixture runtime is greedy only (temperature 0)');
      clock?.advance(latencyMs(prompt));
      const text = respond ? await respond({ prompt, seed, assistance })
        : Object.hasOwn(answers, prompt) ? answers[prompt] : createHash('sha256').update(`${seed}:${prompt}`).digest('hex').slice(0, 16);
      if (typeof text !== 'string') throw new RuntimeRefused(['fixture output must be text']);
      const words = text.split(/\s+/).filter(Boolean);
      // Stop at maxTokens like a real runtime would.
      return words.length > maxTokens ? { text: words.slice(0, maxTokens).join(' '), outputTokens: maxTokens } : { text, outputTokens: words.length };
    },
    async unload() { loaded = null; },
  };
}

export class RuntimeRefused extends Error {
  constructor(problems) { super(`Refused: ${problems.join('; ')}`); this.problems = problems; }
}

/**
 * Why a model may not run, or an empty list. The fixture always may. A real one needs `admitted`, the check that
 * model-admission.mjs makes from an approved admission; without it every real model is refused.
 */
export function modelProblems(model, info, admitted = null) {
  if (model.format === 'fixture') return [];
  return admitted ? admitted(model, info) : [`model ${model.id} has no approved generation (SCENO-INT-24); only fixture models can run`];
}

const validOutput = (out) => typeof out?.text === 'string' && out.text.length <= EVAL_LIMITS.output && Number.isSafeInteger(out.outputTokens) && out.outputTokens >= 0;
/** One answer, or a refusal when it takes longer than `ms`. The signal ends whatever is left of it. */
async function withDeadline(produce, ms, message) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { reject(new RuntimeRefused([message])); controller.abort(); }, ms);
  });
  return Promise.race([(async () => produce(controller.signal))(), deadline]).finally(() => { clearTimeout(timer); controller.abort(); });
}

/** Run one arm using a trusted local fixture adapter. Assistance is controller-owned. */
export async function runPlan({
  adapter, registry, plan, suite, producedBy, clock = { now: () => performance.now() },
  arm = 'baseline', corpusDigest = null, contextForTask = null,
}) {
  const problems = [...validateRegistry(registry), ...validatePlan(plan), ...validateSuite(suite)];
  if (problems.length) throw new RuntimeRefused(problems);
  const info = adapter.info();
  const ep = endpointProblem(info.endpoint);
  if (ep) problems.push(`runtime endpoint: ${ep}`);
  const model = registry.models.find((m) => m.weights.sha256 === plan.model.digest && m.id === plan.model.id);
  if (!model) problems.push('plan model id and digest are not a registry entry');
  else if (model.format !== 'fixture' || plan.model.generation !== null)
    problems.push(`model ${model.id} has no approved generation (SCENO-INT-24); only fixture models can run`);
  if (plan.runtime.name !== info.name || plan.runtime.version !== info.version) problems.push(`plan runtime ${plan.runtime.name} ${plan.runtime.version} is not the adapter ${info.name} ${info.version}`);
  if (plan.suiteDigest !== digest(suite) || plan.startSha !== suite.startSha) problems.push('plan was made for a different suite or commit');
  if (plan.budgets.maxWallMs > 600_000) problems.push('wall budget exceeds the fixture runner limit');
  if (!plan.arms.includes(arm) || ((arm === 'baseline') !== (contextForTask === null)) ||
    (arm === 'retrieval' ? !HEX64.test(corpusDigest ?? '') : corpusDigest !== null)) problems.push('invalid arm or assistance');
  if (typeof producedBy !== 'string' || !ID.test(producedBy)) problems.push('invalid runner identity');
  if (problems.length) throw new RuntimeRefused(problems);
  await adapter.load(model);
  try {
    const results = [];
    for (const task of suite.tasks) {
      const start = clock.now();
      const context = contextForTask?.(task);
      const out = await withDeadline((signal) => adapter.generate({ prompt: task.prompt, seed: plan.seed, maxTokens: plan.budgets.maxOutputTokens,
        temperature: 0, assistance: context?.public ?? null, signal }), plan.budgets.maxWallMs, 'fixture adapter exceeded its wall deadline');
      const wallMs = Math.round(clock.now() - start);
      if (!validOutput(out) || !Number.isSafeInteger(wallMs) || wallMs < 0) throw new RuntimeRefused(['invalid adapter output or clock']);
      const toolCalls = context?.toolCalls?.() ?? 0;
      results.push({ taskId: task.id, output: out.text, usage: { outputTokens: out.outputTokens, wallMs, toolCalls } });
    }
    const { startSha, model: m, runtime, seed, budgets } = plan;
    const run = { schema: EVAL_SCHEMA, kind: 'run', planDigest: digest(plan), arm, producedBy, startSha, model: m, runtime, seed, budgets, corpusDigest, results };
    const invalid = validateRun(run, plan);
    if (invalid.length) throw new RuntimeRefused(invalid);
    return run;
  } finally {
    await adapter.unload();
  }
}

// ---- Benchmark protocol ----------------------------------------------------

export function validateBenchmarkPlan(b) {
  if (!closed(b, ['schema', 'kind', 'modelId', 'modelDigest', 'runtime', 'hardwareFingerprint', 'promptsDigest', 'seed', 'temperature', 'maxTokens', 'warmup', 'repetitions'])) return ['benchmark plan: fields'];
  const e = [];
  if (b.schema !== SCHEMA || b.kind !== 'benchmark-plan') e.push('benchmark plan: schema or kind');
  if (!ID.test(b.modelId ?? '') || !HEX64.test(b.modelDigest ?? '') || !HEX64.test(b.hardwareFingerprint ?? '') || !HEX64.test(b.promptsDigest ?? '')) e.push('benchmark plan: identities');
  if (!closed(b.runtime, ['name', 'version'])) e.push('benchmark plan: runtime');
  if (b.temperature !== 0) e.push('benchmark plan: temperature must be 0 so outputs can be compared');
  if (!(Number.isSafeInteger(b.seed) && b.seed >= 0 && b.seed <= 0xffffffff)) e.push('benchmark plan: seed');
  if (!posInt(b.maxTokens) || !Number.isSafeInteger(b.warmup) || b.warmup < 0 || !posInt(b.repetitions) || b.repetitions < 2) e.push('benchmark plan: maxTokens, warmup (≥ 0) and repetitions (≥ 2)');
  return e;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const nearestRank = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.max(0, Math.ceil(p * s.length) - 1)]; };
const r3 = (n) => Math.round(n * 1000) / 1000;

/**
 * Run the benchmark protocol: warmup passes are discarded, then each prompt is
 * generated `repetitions` times. Outputs must repeat exactly at temperature 0;
 * timings are measurements and summarised, never compared for equality. One answer may take `maxWallMs`.
 */
export async function runBenchmark({ plan, adapter, registry, suite, hardware, clock = { now: () => performance.now() }, maxWallMs = 600_000 }) {
  const problems = [...validateBenchmarkPlan(plan), ...validateRegistry(registry), ...validateSuite(suite)];
  const model = registry.models.find((m) => m.id === plan.modelId);
  const info = adapter.info();
  if (!model || model.weights.sha256 !== plan.modelDigest) problems.push('benchmark model is not the registry entry');
  else if (model.format !== 'fixture') problems.push(`model ${model.id} has no approved generation (SCENO-INT-24); only fixture models can run`);
  if (endpointProblem(info.endpoint)) problems.push(`runtime endpoint: ${endpointProblem(info.endpoint)}`);
  if (plan.runtime?.name !== info.name || plan.runtime?.version !== info.version) problems.push('benchmark runtime is not the adapter');
  if (plan.hardwareFingerprint !== hardware.fingerprint) problems.push('benchmark plan is for different hardware; results would not be comparable');
  if (plan.promptsDigest !== digest(suite)) problems.push('benchmark prompts are not this suite');
  if (problems.length) throw new RuntimeRefused(problems);
  await adapter.load(model);
  const samples = [];
  try {
    for (let rep = -plan.warmup; rep < plan.repetitions; rep++)
      for (const task of suite.tasks) {
        const start = clock.now();
        const out = await withDeadline((signal) => adapter.generate({ prompt: task.prompt, seed: plan.seed, maxTokens: plan.maxTokens, temperature: 0, signal }), maxWallMs, 'benchmark: an answer exceeded its wall deadline');
        const wallMs = clock.now() - start;
        if (!validOutput(out) || out.outputTokens > plan.maxTokens) throw new RuntimeRefused(['benchmark: invalid adapter output']);
        if (rep >= 0) samples.push({ rep, taskId: task.id, outputTokens: out.outputTokens, wallMs: r3(wallMs), outputDigest: createHash('sha256').update(out.text).digest('hex') });
      }
  } finally { await adapter.unload(); }
  const byTask = new Map();
  for (const s of samples) byTask.set(s.taskId, [...(byTask.get(s.taskId) ?? []), s.outputDigest]);
  const nondeterministic = [...byTask].filter(([, ds]) => new Set(ds).size > 1).map(([id]) => id);
  const tps = samples.filter((s) => s.wallMs > 0).map((s) => (s.outputTokens * 1000) / s.wallMs);
  return {
    schema: SCHEMA, kind: 'benchmark', planDigest: digest(plan), evidence: model.format === 'fixture' ? 'fixture' : 'measured',
    samples, summary: { tokensPerSecondMedian: tps.length ? r3(median(tps)) : null, tokensPerSecondP90: tps.length ? r3(nearestRank(tps, 0.9)) : null, wallMsMedian: r3(median(samples.map((s) => s.wallMs))) },
    deterministic: nondeterministic.length === 0, nondeterministic,
  };
}

// ---- CLI -------------------------------------------------------------------

function args(argv) { const o = {}; for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[++i]; return o; }

export async function main(argv) {
  const [cmd, ...rest] = argv;
  const a = args(rest);
  try {
    const gpuCsv = a['gpu-csv'] ? await readFile(a['gpu-csv'], 'utf8') : '';
    if (cmd === 'discover') {
      const hw = discoverHardware({ gpuCsv });
      console.log(JSON.stringify(hw, null, 2));
      return hw.problems.length ? 2 : 0;
    }
    if (cmd === 'check-registry' || cmd === 'fit') {
      const registry = JSON.parse(await readFile(a.registry, 'utf8'));
      const bad = validateRegistry(registry);
      if (bad.length) { console.error(bad.join('\n')); return 2; }
      if (cmd === 'check-registry') {
        const states = await checkInstalled(registry, a.root);
        console.log(JSON.stringify(states, null, 2));
        return states.every((s) => s.state === 'installed') ? 0 : 1;
      }
      const m = registry.models.find((x) => x.id === a.model);
      if (!m) { console.error(`no model ${a.model}`); return 2; }
      const context = Number(a.context ?? m.architecture.contextMax);
      if (!posInt(context) || context > m.architecture.contextMax) { console.error(`context must be 1..${m.architecture.contextMax}`); return 2; }
      const est = memoryEstimate({ parameters: m.parameters, quantization: m.quantization, layers: m.architecture.layers, kvHeads: m.architecture.kvHeads, headDim: m.architecture.headDim, context, fileBytes: m.weights.bytes });
      const fit = fitBudget(est, discoverHardware({ gpuCsv }), { device: a.device ?? 'cpu' });
      console.log(JSON.stringify({ estimate: est, fit }, null, 2));
      return fit.fits ? 0 : 1;
    }
    console.error('usage: local-runtime.mjs discover|check-registry|fit ...');
    return 2;
  } catch (err) {
    console.error(`unusable input: ${err.message}`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main(process.argv.slice(2));
