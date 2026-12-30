/** #446: the qualification harness against programs that answer correctly, wrongly, late or not at all. CPU only: no result here is about a GPU. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cases, SPEC, type Case } from './conformance';
import { BUDGET, CandidateError, deviceProblems, qualify, runCandidate, type Budget, type CandidateDevice } from './qualify';

const program = path.join(import.meta.dirname, '../testing/kernel-candidate.ts'), args = (mode: string, ...more: string[]) => ['--import', 'tsx', program, mode, ...more];
const run = (mode: string, list: Case[] = few, budget: Partial<Budget> = {}, ...more: string[]) => runCandidate([process.execPath, ...args(mode, ...more)], list, { ...BUDGET, ...budget });
const all = cases(), few = all.filter(c => c.records.length < 70), code = (c: CandidateError['code'], text = /./) => (e: unknown) => e instanceof CandidateError && e.code === c && text.test(e.message);

test('a program that answers from the reference passes every kernel, and its receipt names what ran', async () => {
  const r = await qualify(process.execPath, args('good'));
  assert.deepEqual([r.result, r.identicalRuns, r.verdicts.length, r.problems], ['kernels-pass', true, all.length, []]);
  assert.equal(new Set(r.verdicts.map(v => v.kernel)).size, Object.keys(SPEC.kernels).length);
  assert.match(r.program.sha256, /^[0-9a-f]{64}$/);
  assert.equal(r.inputsSha256, SPEC.fixtures.inputsSha256);
});

test('one wrong bit fails its kernel, and results that change between runs show', async () => {
  const wrong = await qualify(process.execPath, args('wrong'), { list: few });
  assert.equal(wrong.result, 'kernels-fail');
  assert.ok(wrong.verdicts.some(v => !v.pass && v.kernel === few[0].kernel));
  const swap = await qualify(process.execPath, args('swap'), { list: few });
  assert.deepEqual([swap.evidence, swap.problems], ['software-or-unknown-device', ['the device changed between two runs']]);
});

test('a software device is never GPU evidence, whatever type it claims, and every missing fact counts against a device', async () => {
  const software = await qualify(process.execPath, args('software'), { list: few });
  assert.deepEqual([software.result, software.evidence, software.problems], ['kernels-pass', 'software-or-unknown-device', ['it is a software device']]);
  const good: CandidateDevice = { name: 'NVIDIA RTX A5000', type: 'discrete', driver: 'NVIDIA', driverInfo: '580.1', vendorId: 0x10de, deviceId: 0x2231, subPixelPrecisionBits: 8, limits: { ...SPEC.dispatch } };
  assert.deepEqual(deviceProblems(good), []);
  for (const [change, reason] of [[{ type: 'cpu' }, /software/], [{ name: 'SwiftShader Device' }, /software/], [{ driver: 'llvmpipe' }, /software/], [{ type: 'virtual' }, /not known/], [{ type: 'other' }, /not known/],
    [{ name: 'Virtio-GPU Venus' }, /not known/], [{ vendorId: 0 }, /vendor/], [{ driver: undefined, driverInfo: undefined }, /driver/], [{ subPixelPrecisionBits: 4 }, /reports 4 bits/], [{ subPixelPrecisionBits: undefined }, /reports no bits/],
    [{ limits: undefined }, /limits/], [{ limits: { ...SPEC.dispatch, maxInvocationsPerWorkgroup: 64 } }, /limits/]] as const) {
    const found = deviceProblems({ ...good, ...change } as CandidateDevice);
    assert.equal(found.length, 1, JSON.stringify(change));
    assert.match(found[0], reason);
  }
});

test('a program that hangs is ended with everything it started, and the receipt says so', { timeout: 30_000 }, async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'scn-kernel-')), file = path.join(folder, 'pids');
  try {
    const began = performance.now(), r = await qualify(process.execPath, args('hang', file), { list: few, budget: { ...BUDGET, timeoutMs: 3000 } });
    assert.ok(performance.now() - began < 6000);
    assert.deepEqual([r.result, r.evidence, r.device, r.verdicts], ['not-finished', 'none', null, []]);
    assert.match(r.problems[0], /^timeout: /);
    const pids = (await readFile(file, 'utf8')).split(' ').map(Number);
    assert.equal(pids.length, 2);
    await new Promise(done => setTimeout(done, 200));
    for (const pid of pids) assert.ok(!await running(pid), `${pid} still runs`);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
/** A process that ended but was not collected yet does not run. */
const running = (pid: number) => readFile(`/proc/${pid}/stat`, 'utf8').then(s => !/\) [ZX] /.test(s), () => false);

test('a crash, a flood, text and incomplete answers are refused, not judged', async () => {
  await Promise.all([
    assert.rejects(run('crash'), code('crash', /device lost/)),
    assert.rejects(run('flood'), code('over-budget')),
    assert.rejects(run('text'), code('bad-output', /JSON/)),
    assert.rejects(run('short'), code('bad-output', /words/)),
    assert.rejects(run('missing'), code('bad-output', /dispatches/)),
    assert.rejects(runCandidate(['/no/such/program'], few), code('crash')),
  ]);
});

test('bad input and too much work are refused before the program starts', async () => {
  const none = ['/no/such/program'], one = few.find(c => c.kernel === 'perspective-project')!;
  const attempt = (c: Case, budget: Partial<Budget> = {}) => runCandidate(none, [c], { ...BUDGET, ...budget });
  await assert.rejects(attempt({ ...one, records: [[0, 0, 0]] }), code('refused-input', /depth/));
  await assert.rejects(attempt({ ...one, records: [[0, 0, NaN]] }), code('refused-input', /finite/));
  await assert.rejects(attempt({ ...one, params: [1, 1, 0, 1] }), code('refused-input', /frame/));
  await assert.rejects(attempt(one, { maxBytes: 100 }), code('over-budget', /bytes/));
  await assert.rejects(attempt(one, { maxRecords: 3 }), code('over-budget', /records/));
});

test('work over one dispatch is split, and comes back in order', async () => {
  const c: Case = { kernel: 'display-encode', name: 'long', params: [], records: Array.from({ length: 65_535 + 10 }, (_, i) => [Math.fround((i % 256) / 255), 0, i < 65_535 ? 0 : 1]) };
  const { words } = await run('good', [c]);
  assert.equal(words[0].length, 65_545 * 3);
  assert.deepEqual([words[0][65_534 * 3 + 2], words[0][65_535 * 3 + 2]], [0, 255]);
});
