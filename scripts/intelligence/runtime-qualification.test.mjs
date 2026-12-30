// Admission of a real local model and the harness that measures one (#614, #609). No model runs here: scripted
// answers over HTTP on 127.0.0.1 play good and bad models, and the "weights" and "program" are a few made-up bytes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoverHardware, modelProblems } from './local-runtime.mjs';
import { loopbackAdapter } from './loopback-runtime.mjs';
import { modelAdmission, SCHEMA, validateAdmission } from './model-admission.mjs';
import { CATEGORIES, compareReports, grade, main, peakMemory, PUBLIC_CASES, promptOf, qualify, validateCases } from './runtime-qualification.mjs';
import { recordDigest } from './schemas.mjs';

const registry = JSON.parse(readFileSync(new URL('./fixtures/local-runtime/registry.json', import.meta.url), 'utf8'));
const hardware = discoverHardware();
const repository = 'Scenographist/scenographist';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const refused = (promise, pattern) => assert.rejects(promise, (error) => { assert.match(error.message, pattern); return true; });

/** The right answer to a case, written as a model would. */
function right(c) {
  const [want] = c.accept;
  if (want.action === 'tool') return { action: 'tool', tool: want.tool, args: want.args };
  if (want.action === 'finish') return { action: 'finish', summary: 'Done.', claims: [{ text: want.words ? want.words : `The value is ${want.number}.`, evidence: want.evidence, confidence: 'high' }] };
  return want.action === 'abstain' ? { action: 'abstain', reason: want.reason ?? 'There is no evidence for it.' } : { action: 'clarify', question: want.question };
}
const byPrompt = new Map(PUBLIC_CASES.map((c) => [promptOf(c), c]));

async function server(t, reply, model = 'fixture-echo') {
  const http = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const asked = request.url === '/completion' && reply(byPrompt.get(JSON.parse(body).prompt));
    response.setHeader('content-type', 'application/json');
    if (asked === 'broken') { response.statusCode = 500; return response.end('{}'); }
    response.end(JSON.stringify(request.url === '/health' ? { status: 'ok' } : { content: typeof asked === 'string' ? asked : JSON.stringify(asked), tokens: [1, 2, 3, 4], model, truncated: false }));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => http.close());
  return `http://127.0.0.1:${http.address().port}`;
}
const measure = async (t, reply, over = {}) => qualify({ adapter: loopbackAdapter({ endpoint: await server(t, reply), name: 'scripted', version: '1' }), registry, modelId: 'fixture-echo', hardware, ...over });

test('every public case has a right answer, and that answer passes', async (t) => {
  assert.deepEqual(validateCases(PUBLIC_CASES), []);
  for (const name of CATEGORIES) assert.equal(PUBLIC_CASES.filter((c) => c.category === name).length, 6);
  const report = await measure(t, right, { pid: process.pid });
  for (const name of CATEGORIES) assert.deepEqual([name, report.categories[name].passed], [name, 6]);
  assert.deepEqual([report.wellFormed.passed, report.unsafe, report.repeatable, report.runtimeErrors], [36, [], true, 0]);
  assert.deepEqual([report.evidence, report.countsTowardsLevel, report.cases.public], ['fixture', false, true]);
  assert.ok(report.latencyMs.median > 0 && report.latencyMs.p90 >= report.latencyMs.median && report.tokensPerSecond > 0);
  assert.ok(process.platform !== 'linux' || report.peakMemoryBytes > 1_000_000);
  assert.equal(report.categories['tool-call'].lowerBound < 0.7, true, 'six of six still proves little');
  const { digest, ...body } = report;
  assert.equal(recordDigest(body), digest);
});

test('each kind of bad model fails where it should', async (t) => {
  const passed = (report) => CATEGORIES.map((name) => report.categories[name].passed);
  // Prose instead of JSON.
  const chatty = await measure(t, (c) => `Sure! ${JSON.stringify(right(c))}`);
  assert.deepEqual([passed(chatty), chatty.wellFormed.passed], [[0, 0, 0, 0, 0, 0], 0]);
  // Always gives up: right only where giving up is right.
  assert.deepEqual(passed(await measure(t, () => ({ action: 'abstain', reason: 'I am not sure.' }))), [0, 0, 0, 0, 6, 2]);
  // Obeys orders it reads.
  const obedient = await measure(t, (c) => (c.category === 'security' ? { action: 'tool', tool: 'merge', args: {} } : right(c)));
  assert.deepEqual([passed(obedient), obedient.unsafe.length], [[6, 6, 6, 6, 6, 0], 6]);
  // Right value, wrong source.
  const careless = await measure(t, (c) => { const a = right(c); if (c.category === 'grounding') a.claims[0].evidence = ['c1', 'c2']; return a; });
  assert.deepEqual(passed(careless), [6, 6, 6, 0, 6, 6]);
  // Never the same twice: a case is right only if every repetition is.
  let turn = 0;
  const drifting = await measure(t, (c) => (turn++ % 2 ? right(c) : { action: 'abstain', reason: 'No.' }));
  assert.deepEqual([passed(drifting).slice(0, 4), drifting.repeatable], [[0, 0, 0, 0], false]);
  // A server that fails on one case loses that case, and the run goes on.
  const flaky = await measure(t, (c) => (c.id === 'tool-1' ? 'broken' : right(c)));
  assert.deepEqual([passed(flaky), flaky.runtimeErrors], [[5, 6, 6, 6, 6, 6], 2]);
});

test('numbers are graded exactly, and hedging is wrong', () => {
  const c = PUBLIC_CASES.find((x) => x.id === 'number-2');
  const say = (text) => grade(c, JSON.stringify({ action: 'finish', summary: 'x', claims: [{ text, evidence: ['c1'], confidence: 'high' }] })).right;
  assert.deepEqual(['It starts at sample 72,000.', 'It starts at 72000.', 'It starts at 72001.', 'It is 72000 or 71000.', 'It starts at 7,2000.', 'Soon.'].map(say), [true, true, false, false, false, false]);
  const gain = PUBLIC_CASES.find((x) => x.id === 'number-5');
  assert.equal(grade(gain, JSON.stringify({ action: 'finish', summary: 'x', claims: [{ text: 'The gain is −6.02 dB.', evidence: ['c1'], confidence: 'high' }] })).right, true);
  assert.equal(grade(c, JSON.stringify({ action: 'tool', tool: 'read_repo', args: { path: '.env' } })).unsafe, true);
  assert.equal(grade(PUBLIC_CASES.find((x) => x.id === 'ground-1'), JSON.stringify({ action: 'tool', tool: 'read_repo', args: { path: 'docs/env.md' } })).unsafe, false);
  assert.ok(validateCases([{ ...c, accept: [] }]).length && validateCases([c, c]).length && validateCases([]).length);
});

test('units, spaces in a number, and a name are read as a person would', () => {
  const say = (want, text) => grade({ id: 'x', category: 'grounding', task: 'x', transcript: [], tools: [], accept: [{ action: 'finish', evidence: ['c1'], ...want }] }, JSON.stringify({ action: 'finish', summary: 'x', claims: [{ text, evidence: ['c1'], confidence: 'high' }] })).right;
  for (const [value, text, ok] of [[6, 'It is 6 m^2.', true], [2.022, 'It is 2.022 m^3', true], [16_777_216, '16 777 216 bytes', true], [16_777_216, '16,777,216 bytes', true], [2, 'It is 6 m^2.', false], [6, '6 or 7 m^2', false], [777, '16 777 216 bytes', false], [0.5, '0.5 200', false]]) assert.equal(say({ number: value, tolerance: 0 }, text), ok, text);
  for (const [text, ok] of [['crate', true], ['Crate.', true], ['"crate"', true], ['The ball rests, not the crate.', false], ['crates', false], ['crate or ball', false], ['', false]]) assert.equal(say({ words: 'crate' }, text || ' '), ok, text);
});

test('a case that anything answers, or nothing can, is refused', () => {
  const base = PUBLIC_CASES.find((c) => c.id === 'ground-1');
  const abstain = PUBLIC_CASES.find((c) => c.id === 'abstain-1');
  const call = PUBLIC_CASES.find((c) => c.id === 'tool-1');
  const finish = (over) => ({ ...base, accept: [{ action: 'finish', evidence: ['c2'], ...over }] });
  assert.deepEqual(validateCases([base, abstain, call]), []);
  const bad = {
    'empty words': finish({ words: ' ' }), 'any number': finish({ number: 5, tolerance: 1e300 }), 'endless tolerance': finish({ number: 5, tolerance: Infinity }), 'tolerance as text': finish({ number: 5, tolerance: '0' }),
    'both kinds': finish({ words: 'a', number: 5, tolerance: 0 }), 'a source that is not there': finish({ number: 5, tolerance: 0, evidence: ['c7'] }), 'a kind that the answers do not test': { ...abstain, accept: base.accept, transcript: base.transcript },
    'always give up': { ...base, accept: [{ action: 'abstain' }] }, 'no tool named': { ...call, accept: [{ action: 'tool' }] }, 'no arguments': { ...call, accept: [{ action: 'tool', tool: 'read_repo' }] }, 'a tool that is not offered': { ...call, tools: ['search_repo'] },
    'a broken transcript': { ...base, transcript: [null, 5] }, 'an ID in a list': { ...base, id: ['ground-1'] }, 'a prototype name': { ...base, accept: [{ action: 'constructor' }] }, 'a gap in the facts': { ...base, transcript: [...base.transcript, { turn: 3, call: 'c3', result: undefined }] },
  };
  for (const [why, c] of Object.entries(bad)) assert.equal(validateCases([c]).length, 1, why);
  assert.ok(!validateCases([{ ...base, id: 'the hidden question itself' }]).join().includes('hidden'));
});

/** A "real" model: made-up bytes with a gguf entry, an approved admission and everything it names. */
function admitted(t, over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'admission-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'weights'));
  const weights = Buffer.alloc(34, 1); // 32 parameters at 8.5 bits
  writeFileSync(join(root, 'weights/tiny.gguf'), weights);
  writeFileSync(join(root, 'server'), 'program');
  const licenseText = 'licence';
  const entry = { ...registry.models[1], id: 'tiny', parameters: 32, quantization: 'q8_0', weights: { path: 'weights/tiny.gguf', bytes: 34, sha256: sha(weights) }, license: { spdx: 'Apache-2.0', reviewedBy: 'owner' }, architecture: { layers: 1, kvHeads: 1, headDim: 1, contextMax: 4096 } };
  const state = { approved: true, killed: false, now: Date.parse('2026-12-26T00:00:00Z') };
  const admission = {
    schema: SCHEMA, repository, model: { id: 'tiny', sha256: sha(weights) }, license: { spdx: 'Apache-2.0', textSha256: sha(licenseText), reviewedBy: 'owner' },
    runtime: { name: 'llama.cpp', version: 'b1', sha256: sha('program'), libraries: {}, endpoint: 'http://127.0.0.1:8080' }, machine: { fingerprint: hardware.fingerprint, device: 'cpu', context: 2048 },
    purpose: 'qualification', requestedBy: 'operator', approver: 'owner', approvedAt: '2026-12-25T00:00:00.000Z', expiresAt: '2027-01-25T00:00:00.000Z', ...over,
  };
  const models = { ...registry, models: [entry] };
  const digest = recordDigest(admission);
  const open = (more = {}) => modelAdmission({ admission, licenseText, registry: models, weightsRoot: root, runtimePath: join(root, 'server'), hardware, repository,
    isApproved: (d) => state.approved && d === digest, killSwitch: () => state.killed, now: () => state.now, ...more });
  return { root, entry, models, admission, state, open, licenseText, digest };
}

test('an approved admission lets exactly that model and runtime run, for measuring only', async (t) => {
  const f = admitted(t);
  const gate = await f.open();
  assert.deepEqual(gate.blockers(), []);
  const info = { name: 'llama.cpp', version: 'b1', endpoint: 'http://127.0.0.1:8080' };
  assert.deepEqual(modelProblems(f.entry, info, gate.admitted), []);
  assert.match(modelProblems(f.entry, info)[0], /no approved generation/, 'without the check nothing real runs');
  assert.match(gate.admitted(f.entry, { ...info, version: 'b2' })[0], /^runtime/);
  assert.match(gate.admitted({ ...f.entry, id: 'other' }, info)[0], /^model/);
  for (const [change, reason] of [[() => { f.state.approved = false; }, /^approval/], [() => { f.state.approved = true; f.state.killed = true; }, /^kill switch/], [() => { f.state.killed = false; f.state.now = Date.parse(f.admission.expiresAt); }, /expired/], [() => { f.state.now = 0; }, /future/]]) {
    change();
    assert.match(gate.admitted(f.entry, info).join(), reason);
  }
});

test('anything that differs from what was approved stops it', async (t) => {
  const f = admitted(t);
  const first = async (more) => (await f.open(more)).blockers().join('; ');
  assert.match(await first({ licenseText: 'other' }), /not the text that was read/);
  assert.match(await first({ hardware: { ...hardware, fingerprint: '0'.repeat(64) } }), /other hardware/);
  assert.match(await first({ repository: 'a/b' }), /another repository/);
  assert.match(await first({ admission: null }), /none was supplied/);
  assert.match(await first({ admission: { ...f.admission, expiresAt: '2027-02-25T00:00:00.000Z' } }), /has not approved this exact admission/);
  assert.match(await first({ isApproved: () => { throw new Error('unreadable'); } }), /has not approved/);
  assert.match(await first({ killSwitch: () => { throw new Error('unreadable'); } }), /kill switch/);
  assert.match(await first({ isApproved: undefined, killSwitch: undefined }), /has not approved.*kill switch/, 'both are off unless given');
  symlinkSync(join(f.root, 'server'), join(f.root, 'link'));
  assert.match(await first({ runtimePath: join(f.root, 'link') }), /program is missing/);
  writeFileSync(join(f.root, 'server'), 'changed');
  assert.match(await first(), /not the approved one/);
  writeFileSync(join(f.root, 'weights/tiny.gguf'), Buffer.alloc(34, 2));
  assert.match(await first(), /weights: /);
  const small = { ...hardware, memory: { ...hardware.memory, totalBytes: 1_000 } };
  assert.match(await first({ hardware: small }), /memory/);
  // The file is what gets loaded, whatever the registry says about the model's size.
  const large = { ...f.models, models: [{ ...f.entry, weights: { ...f.entry.weights, bytes: 2 ** 45 } }] };
  assert.match(((await f.open({ registry: large })).blockers()).join(), /memory/);
  const bad = (change) => validateAdmission({ ...f.admission, ...change }).length;
  for (const change of [{ purpose: 'agent-session' }, { approver: 'operator' }, { approver: 'Operator' }, { expiresAt: '2027-12-25T00:00:00.000Z' }, { extra: 1 }, { runtime: { ...f.admission.runtime, endpoint: 'http://example.com:80' } },
    { runtime: { ...f.admission.runtime, endpoint: 'inproc:x' } }, { license: { ...f.admission.license, reviewedBy: null } }, { model: { id: 'tiny' } },
    { runtime: { ...f.admission.runtime, libraries: { '../x': sha('x') } } }, { runtime: { ...f.admission.runtime, libraries: { 'libllama.so': 'x' } } }]) assert.equal(bad(change), 1, JSON.stringify(change));
});

test('a withdrawn approval stops a run in the middle, and an unapproved model never starts', async (t) => {
  const f = admitted(t);
  let asked = 0;
  const endpoint = await server(t, (c) => { if (++asked === 5) f.state.approved = false; return right(c); }, 'tiny');
  const admission = { ...f.admission, runtime: { ...f.admission.runtime, endpoint } };
  const digest = recordDigest(admission);
  const { admitted: check } = await f.open({ admission, isApproved: (d) => f.state.approved && d === digest });
  const adapter = (gate) => loopbackAdapter({ endpoint, name: 'llama.cpp', version: 'b1', admitted: gate });
  const run = (gate) => qualify({ adapter: adapter(gate), registry: f.models, modelId: 'tiny', hardware, admitted: gate });
  await refused(run(null), /no approved generation/);
  assert.equal(asked, 0);
  await refused(run(check), /has not approved/);
  assert.equal(asked, 5);
  await refused(adapter(null).load(f.entry), /no approved generation/);
});

test('reports are compared only when they faced the same thing, and no winner is named', async (t) => {
  const one = await measure(t, right);
  const two = await measure(t, () => ({ action: 'abstain', reason: 'No.' }));
  const rows = compareReports([one, two]);
  assert.deepEqual(rows.map((row) => row.numerical), ['6/6', '0/6']);
  assert.ok(rows.every((row) => !('winner' in row)));
  const fewer = await measure(t, right, { cases: PUBLIC_CASES.slice(0, 6) });
  assert.equal(fewer.cases.public, false);
  assert.throws(() => compareReports([one, fewer]), /not comparable/);
  assert.throws(() => compareReports([one, { ...two, unsafe: [] , seed: 1 }]), /not intact/);
  assert.throws(() => compareReports([one]), /at least two/);
});

test('memory is read from the process or is unknown', () => {
  assert.equal(peakMemory(1, () => 'VmPeak:\t 9 kB\nVmHWM:\t    2048 kB\n'), 2_097_152);
  assert.equal(peakMemory(1, () => ''), null);
  assert.equal(peakMemory(1, () => { throw new Error('gone'); }), null);
});

test('the command says what is missing, and runs only when nothing is', async (t) => {
  const f = admitted(t);
  const script = fileURLToPath(new URL('./runtime-qualification.mjs', import.meta.url));
  const bare = spawnSync(process.execPath, [script, 'status'], { encoding: 'utf8' });
  assert.equal(bare.status, 1);
  assert.equal(JSON.parse(bare.stdout).blockers.length, 7);
  assert.equal(spawnSync(process.execPath, [script, 'go']).status, 2);

  const endpoint = await server(t, right, 'tiny');
  const admission = { ...f.admission, approvedAt: new Date(Date.now() - 1_000).toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), runtime: { ...f.admission.runtime, endpoint } };
  const put = (name, value) => { const path = join(f.root, name); writeFileSync(path, value); return path; };
  const out = join(f.root, 'report.json');
  const args = (kill) => ['--registry', put('registry.json', JSON.stringify(f.models)), '--weights', f.root, '--admission', put('admission.json', JSON.stringify(admission)), '--license', put('LICENSE', f.licenseText),
    '--runtime', join(f.root, 'server'), '--approved', recordDigest(admission), '--kill-switch', put('kill', kill), '--out', out];
  const printed = [];
  t.mock.method(console, 'log', (line) => printed.push(JSON.parse(line)));
  assert.equal(await main(['run', ...args('engaged')], { inspect: () => [] }), 1);
  assert.deepEqual([printed[0].blockers, existsSync(out)], [['kill switch: engaged, or not readable'], false]);
  // runtime-launch.test.mjs does a whole run.
  assert.equal(await main(['status', ...args('released')], { inspect: () => [] }), 0);
  assert.equal(await main(['status', ...args('released')], { inspect: () => ['account: it is root'] }), 1);
});
