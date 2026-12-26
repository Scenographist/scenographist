import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFixtureEvaluation, scoreFixtureEvaluation, sealFixtureInputs } from './fixture-evaluation.mjs';
import { checkInstalled, discoverHardware, fixtureAdapter, memoryEstimate } from './local-runtime.mjs';
import { SCHEMA, digest } from './sealed-eval.mjs';

const modelRoot = fileURLToPath(new URL('./fixtures/local-runtime/', import.meta.url));
const leaf = JSON.parse(readFileSync(join(modelRoot, 'registry.json'), 'utf8'));
const registry = { ...leaf, models: [{ ...leaf.models[0], architecture: { ...leaf.models[0].architecture, contextMax: 4096 } }] };
const model = registry.models[0];
const commits = (dir) => execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

function input() {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const startSha = commits(repo);
  const suite = { schema: SCHEMA, kind: 'suite', id: 'offline-comparison', startSha, tasks: [
    { id: 'format', prompt: 'Return the canonical display label for the measurement fixture.', oracle: 'exact' },
    { id: 'wall', prompt: 'Name the wall material using the specification document.', oracle: 'exact' },
    { id: 'area', prompt: 'Determine the total fixture area from 140 and 275 square metres.', oracle: 'exact' },
  ] };
  // The execution API receives neither this object nor these complete answer strings.
  const oracle = { schema: SCHEMA, kind: 'oracle', suiteDigest: digest(suite), canary: 'SCENO-CANARY-0123456789abcdef0123456789abcdef', answers: {
    format: 'display dimensions in metres',
    wall: 'the wall material is birch plywood',
    area: 'the total fixture area is 415 square metres',
  } };
  const corpus = { schema: SCHEMA, kind: 'corpus', docs: [
    { id: 'wall-stock', text: 'The wall material specification names birch plywood as stock.' },
    { id: 'tokens', text: 'Names of scenic assets are kept in a simple fixture register.' },
  ] };
  const plan = { schema: SCHEMA, kind: 'plan', suiteDigest: digest(suite), startSha,
    model: { id: model.id, digest: model.weights.sha256, generation: null }, runtime: { name: 'fixture-runtime', version: '1' },
    seed: 73, budgets: { maxOutputTokens: 20, maxWallMs: 100, maxToolCalls: 1 }, arms: ['baseline', 'retrieval', 'tools'],
  };
  const hardware = discoverHardware({ probe: { platform: () => 'mock', arch: () => 'fixture', cpus: () => [{ model: 'Fixture CPU' }],
    totalmem: () => 2 ** 32, freemem: () => 2 ** 31 } });
  return { repo, suite, oracle, corpus, plan, hardware, modelRoot, registry };
}

function adapterFactory(clock, respond) {
  return () => fixtureAdapter({ clock, respond: respond ?? (({ prompt, assistance }) => {
    if (prompt.includes('display')) return ['display dimensions', 'in metres'].join(' ');
    if (prompt.includes('wall') && assistance?.retrieved?.length) {
      const material = assistance.retrieved[0].text.match(/names (.+) as stock/)?.[1];
      return ['the wall material is', material].join(' ');
    }
    if (prompt.includes('area') && assistance?.useTool) {
      const split = prompt.match(/\d+/g).map(Number);
      return `the total fixture area is ${assistance.useTool('sum-integers', split)} square metres`;
    }
    return 'fixture abstained';
  }) });
}

function start(f, respond, over = {}) {
  let tick = 0;
  const clock = { now: () => tick, advance: (ms) => { tick += ms; } };
  const { oracle: _held, ...publicInputs } = f;
  const inputSeal = sealFixtureInputs({ ...f, scorer: 'scorer-fixture' });
  return runFixtureEvaluation({ ...publicInputs, inputSeal, expectedInputSealDigest: inputSeal.digest,
    clock, producedBy: 'runner-fixture', makeAdapter: adapterFactory(clock, respond), ...over });
}

function scored(f, execution, over = {}) {
  return scoreFixtureEvaluation({ ...f, execution, expectedOracleDigest: digest(f.oracle), scorer: 'scorer-fixture', ...over });
}

test('executes three pinned fixture arms with independently scored, deterministic results', async (t) => {
  const f = input();
  const executed = await start(f);
  assert.deepEqual(await start(f), executed);
  const verdict = scored(f, executed);
  assert.equal(verdict.outcome, 'scored');
  assert.deepEqual(verdict.results.map((r) => [r.arm, r.passed, r.total, r.outputTokens, r.wallMs, r.toolCalls]), [
    ['baseline', 1, 3, 8, 15, 0],
    ['retrieval', 2, 3, 12, 15, 0],
    ['tools', 2, 3, 14, 15, 1],
  ]);
  assert.doesNotMatch(JSON.stringify(verdict), /birch plywood|SCENO-CANARY/);
  const reordered = { ...f, plan: { ...f.plan, arms: ['tools', 'baseline', 'retrieval'] } };
  const ordered = scored(reordered, await start(reordered));
  assert.deepEqual(ordered.results.map((result) => [result.arm, result.outputTokens, result.toolCalls]),
    [['tools', 14, 1], ['baseline', 8, 0], ['retrieval', 12, 0]]);
  t.diagnostic(JSON.stringify({ head: f.suite.startSha, digest: verdict.digest, evidence: verdict.evidence, results: verdict.results }));
});

test('a separately sealed oracle, independent scorer, and contamination check gate comparison', async () => {
  const f = input();
  const executed = await start(f);
  assert.throws(() => scored(f, executed, { scorer: 'runner-fixture' }), /independent/);
  assert.throws(() => scored(f, executed, { scorer: 'Runner-Fixture' }), /independent/);
  await assert.rejects(start(f, undefined, { producedBy: 'Scorer-Fixture' }), /unsealed/);
  assert.throws(() => scored(f, executed, { expectedOracleDigest: '0'.repeat(64) }), /commitment mismatch/);
  const unknown = { ...f, corpus: { ...f.corpus, docs: [...f.corpus.docs, { id: 'leak', text: f.oracle.answers.wall }] } };
  await assert.rejects(start(unknown, () => assert.fail('tainted corpus reached the adapter')), /contamination/);
  const tainted = scored(f, await start(f, () => f.oracle.canary.toLowerCase()));
  assert.equal(tainted.outcome, 'withheld');
  assert.throws(() => scored(f, { ...executed, runs: [executed.runs[0]] }), /public commitments/);
});

test('the starting commit must be in this repository, whatever the environment says', async (t) => {
  const f = input();
  const other = mkdtempSync(join(tmpdir(), 'fixture-other-'));
  const before = process.env.GIT_DIR;
  t.after(() => { rmSync(other, { recursive: true }); if (before === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = before; });
  await assert.rejects(start(f, undefined, { repo: other }), /starting commit/);
  process.env.GIT_DIR = execFileSync('git', ['-C', f.repo, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim();
  await assert.rejects(start(f, undefined, { repo: other }), /starting commit/);
});

test('model bytes and hardware budget are checked before the adapter runs; only the declared tool can run', async () => {
  const f = input();
  await assert.rejects(start({ ...f, hardware: { ...f.hardware, memory: { totalBytes: 1000 } } }), /memory budget/);
  await assert.rejects(start({ ...f, modelRoot: tmpdir() }), /bytes do not match/);
  await assert.rejects(start(f, ({ assistance }) => assistance?.useTool?.('file-read', [1, 2]) ?? 'fixture abstained'), /tool denied/);
  await assert.rejects(start(f, ({ assistance }) => {
    if (assistance?.useTool) { assistance.useTool('sum-integers', [1, 2]); assistance.useTool('sum-integers', [1, 2]); }
    return 'fixture abstained';
  }), /tool budget exceeded/);
});

test('memory and local registry checks reject unsafe ranges and parent-directory links', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sceno-model-paths-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(join(modelRoot, 'weights'), join(root, 'weights'), 'dir');
  assert.equal((await checkInstalled(registry, root))[0].state, 'unsafe');
  assert.throws(() => memoryEstimate({ parameters: 1, quantization: 'constructor', layers: 1, kvHeads: 1, headDim: 1, context: 1 }), /unknown quantization/);
  assert.throws(() => memoryEstimate({ parameters: 1, quantization: 'f16', layers: Number.MAX_SAFE_INTEGER, kvHeads: 4, headDim: 128, context: 4096 }), /safe integer/);
});

test('the same harness can use another pinned mock adapter and refuses a stalled runtime', async () => {
  const f = input();
  const runtime = { name: 'second-fixture', version: '2' };
  const alternate = { ...f, plan: { ...f.plan, runtime } };
  const actual = await start(alternate, null, { makeAdapter: () => ({
    info: () => ({ ...runtime, endpoint: 'inproc:second' }),
    async load() {},
    async generate() { return { text: 'fixture abstained', outputTokens: 2 }; },
    async unload() {},
  }) });
  assert.deepEqual(scored(alternate, actual).results.map((result) => result.passed), [0, 0, 0]);
  const short = { ...f, plan: { ...f.plan, budgets: { ...f.plan.budgets, maxWallMs: 10 } } };
  let aborted = false;
  await assert.rejects(start(short, null, { makeAdapter: () => ({
    ...fixtureAdapter(),
    async generate({ signal }) { return new Promise(() => signal.addEventListener('abort', () => { aborted = true; })); },
  }) }), /wall deadline/);
  assert.equal(aborted, true);
});
