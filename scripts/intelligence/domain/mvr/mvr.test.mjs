// SCENO-INT-13 (#593). Run: MVR_PYTHON=<python with pymvr, pygdtf> node --test scripts/intelligence/domain/mvr/*.test.mjs
// Generates the five rigs, runs the collector (verify.py + extra controls +
// committed BlenderDMX records) and checks the receipt with the closed
// validator, then tampers with it. Skips, saying why, if the pinned parsers
// are not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { REQUIRED_CONTROLS, validateMvrReceipt } from './validate.mjs';

const ROOT = resolve(import.meta.dirname, '../../../..');
const PY = process.env.MVR_PYTHON || 'python3';
const ready = spawnSync(PY, ['-I', '-c', 'import pymvr, pygdtf'], { encoding: 'utf8' }).status === 0;
const opt = { skip: ready ? false : `${PY} cannot import pymvr and pygdtf (pip install --require-hashes -r scripts/mvr/requirements.txt)` };

let cached = null;
function receipt() {
  if (cached) return structuredClone(cached);
  const dir = mkdtempSync(join(tmpdir(), 'mvr-receipt-'));
  const gen = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/mvr/generate.ts', dir], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(gen.status, 0, gen.stderr);
  const out = join(dir, 'receipt.json');
  const run = spawnSync(PY, ['-I', 'scripts/intelligence/domain/mvr/collect.py', dir, '--out', out], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  cached = JSON.parse(readFileSync(out, 'utf8'));
  return structuredClone(cached);
}
const codes = (doc, root = ROOT) => validateMvrReceipt(doc, { root }).map((p) => p.code);

test('positive: five rigs pass the parser receivers, every control is detected, and the receipt is valid against the files', opt, () => {
  const r = receipt();
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(r.summary, { rigs: 5, rigsPassed: 5, controls: REQUIRED_CONTROLS.length, controlsDetected: REQUIRED_CONTROLS.length });
  assert.deepEqual(validateMvrReceipt(r, { root: ROOT }), []);
  assert.deepEqual(r.parserReceivers.map((p) => [p.name, p.receiverClass]), [['pymvr', 'parser-library'], ['pygdtf', 'parser-library']]);
});

test('application evidence is recorded, not re-run, and its mismatches stay findings', opt, () => {
  const r = receipt();
  const dmx = r.applicationRecords.find((a) => a.path.endsWith('blenderdmx.json'));
  assert.equal(dmx.receiver.name, 'BlenderDMX');
  assert.equal(dmx.receiver.receiverClass, 'software-application');
  assert.equal(dmx.observation, 'recorded');
  assert.ok(dmx.counts.mismatch > 0 && dmx.counts.lost > 0, 'the committed record shows nested-rig mismatches and losses');
  assert.ok(r.findings.some((f) => f.status === 'mismatch') && r.findings.some((f) => f.status === 'lost'));
  assert.ok(r.notRun.some((n) => n.area === 'application-rerun'));
});

test('verify.py now checks the FixtureID string (control fixture-id-change)', opt, () => {
  const c = receipt().controls.find((x) => x.id === 'fixture-id-change');
  assert.equal(c.detected, true);
});

const tamper = {
  'parser version drift': [(r) => { r.parserReceivers[0].version = '9.9.9'; }, 'parser-version-drift'],
  'receiver claimed physical': [(r) => { r.applicationRecords[0].receiver.receiverClass = 'physical-console'; }, 'physical-not-supported'],
  'parser removed': [(r) => { r.parserReceivers.pop(); }, 'parser-set'],
  'undetected control hidden as detected': [(r) => { r.controls[0].how = 'accepted by verify.py'; }, 'control-contradiction'],
  'control dropped': [(r) => { r.controls = r.controls.filter((c) => c.id !== 'duplicate-uuid'); r.summary.controls -= 1; r.summary.controlsDetected -= 1; }, 'missing-control'],
  'undetected control with pass verdict': [(r) => { r.controls[0].detected = false; r.summary.controlsDetected -= 1; }, 'verdict-mismatch'],
  'mismatches hidden': [(r) => { const a = r.applicationRecords[0]; a.counts.ok += a.counts.mismatch; delete a.counts.mismatch; }, 'recount-mismatch'],
  'findings dropped': [(r) => { r.findings = []; }, 'findings-mismatch'],
  'record digest altered': [(r) => { r.applicationRecords[1].sha256 = '0'.repeat(64); }, 'digest-mismatch'],
  'checker digest altered': [(r) => { r.checker[0].sha256 = 'f'.repeat(64); }, 'digest-mismatch'],
  'writer path escapes': [(r) => { r.writer.path = '../outside.ts'; }, 'bad-path'],
  'rig failed but counted': [(r) => { r.parserRows[0].status = 'fail'; }, 'fail-without-error'],
  'pass without content': [(r) => { r.parserRows[1].fixtures = 0; }, 'pass-without-content'],
  'duplicate rig': [(r) => { r.parserRows[1].rig = r.parserRows[0].rig; }, 'duplicate-rig'],
  'summary inflated': [(r) => { r.summary.rigsPassed += 1; }, 'summary-mismatch'],
  'impossible date': [(r) => { r.applicationRecords[0].date = '2026-02-30'; }, 'bad-date'],
  'observed without lane': [(r) => { r.applicationRecords[0].observation = 'observed'; }, 'observation'],
  'not-run dropped': [(r) => { r.notRun = r.notRun.filter((n) => n.area !== 'dmx-output'); }, 'missing-not-run'],
  'unknown field': [(r) => { r.extra = true; }, 'unknown-field'],
  'receiver is the checker': [(r) => { r.checker.push({ path: 'scripts/pymvr_shim.py', sha256: 'a'.repeat(64) }); }, 'receiver-is-checker'],
};
for (const [name, [mutate, code]] of Object.entries(tamper))
  test(`adversarial receipt: ${name} is refused (${code})`, opt, () => {
    const r = receipt();
    mutate(r);
    assert.ok(codes(r).includes(code), `expected ${code}; got ${codes(r).join(', ') || 'none'}`);
  });
