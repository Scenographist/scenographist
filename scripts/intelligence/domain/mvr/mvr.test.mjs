// SCENO-INT-13 (#593). Run: MVR_PYTHON=<python with pymvr, pygdtf> node --test scripts/intelligence/domain/mvr/*.test.mjs
// Generates the five rigs, runs the collector (verify.py + extra controls +
// committed BlenderDMX records) and checks the receipt with the closed
// validator, then tampers with it. Skips, saying why, if the pinned parsers
// are not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { EnvelopeError, domainEnvelopes } from '../../domain-envelopes.mjs';
import { validate } from '../../schemas.mjs';
import { APP_RECORDS, CHECKER_FILES, REQUIRED_CONTROLS, validateMvrReceipt } from './validate.mjs';

const ROOT = resolve(import.meta.dirname, '../../../..');
const PY = process.env.MVR_PYTHON || 'python3';
const ready = spawnSync(PY, ['-I', '-c', 'import pymvr, pygdtf'], { encoding: 'utf8' }).status === 0;
const opt = { skip: ready ? false : `${PY} cannot import pymvr and pygdtf (pip install --require-hashes -r scripts/mvr/requirements.txt)` };

let cached = null, archives = null;
function receipt() {
  if (cached) return structuredClone(cached);
  const dir = mkdtempSync(join(tmpdir(), 'mvr-receipt-'));
  const gen = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/mvr/generate.ts', dir], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(gen.status, 0, gen.stderr);
  const out = join(dir, 'receipt.json');
  const run = spawnSync(PY, ['-I', 'scripts/intelligence/domain/mvr/collect.py', dir, '--out', out], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  archives = dir;
  cached = JSON.parse(readFileSync(out, 'utf8'));
  return structuredClone(cached);
}
const codes = (doc, root = ROOT) => validateMvrReceipt(doc, { root, archives }).map((p) => p.code);

test('positive: five rigs pass the parser receivers, every control is detected, and the receipt is valid against the files', opt, () => {
  const r = receipt();
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(r.summary, { rigs: 5, rigsPassed: 5, controls: REQUIRED_CONTROLS.length, controlsDetected: REQUIRED_CONTROLS.length });
  assert.deepEqual(validateMvrReceipt(r, { root: ROOT, archives }), []);
  assert.equal(r.verdictScope, 'parser-library-only');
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
  assert.equal(r.applicationOutcome, 'findings', 'a parser pass does not hide what the application showed');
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
  'outcome called clean': [(r) => { r.applicationOutcome = 'clean'; }, 'application-outcome'],
  'verdict scope widened': [(r) => { r.verdictScope = 'all-receivers'; }, 'verdict-scope'],
  'all application records omitted': [(r) => { r.applicationRecords = []; r.findings = []; r.applicationOutcome = 'clean'; }, 'record-set'],
  'checks inflated': [(r) => { const c = r.applicationRecords[1].checks; c.passed += 10; c.total += 10; }, 'recount-mismatch'],
  'record receiver renamed': [(r) => { r.applicationRecords[2].receiver.name = 'grandMA3'; }, 'recount-mismatch'],
  'record date moved': [(r) => { r.applicationRecords[0].date = '2026-12-20'; }, 'recount-mismatch'],
  'rig swapped for an invented one': [(r) => { r.parserRows[0].rig = 'invented'; }, 'rig-set'],
  'rig left out': [(r) => { r.parserRows.pop(); r.summary.rigs--; r.summary.rigsPassed--; }, 'rig-set'],
  'object count wrong for the rig': [(r) => { r.parserRows[0].objects += 1; }, 'row-source-mismatch'],
  'archive digest altered': [(r) => { r.parserRows[0].mvrSha256 = '0'.repeat(64); }, 'archive-mismatch'],
  'parser version and pin changed together': [(r) => { r.parserReceivers[0].version = r.parserReceivers[0].pinnedVersion = '9.9.9'; }, 'pin-mismatch'],
  'control caught for the wrong reason': [(r) => { r.controls[2].how = 'KeyError at: unrelated line'; }, 'control-contradiction'],
  'another real file named as the source': [(r) => { r.source.path = 'package.json'; }, 'unexpected-file'],
  'checker file left out': [(r) => { r.checker.pop(); }, 'unexpected-file'],
  'not a date': [(r) => { r.applicationRecords[0].date = '2026-99-99'; }, 'bad-date'],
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

test('a symbolic link inside root is not followed, even to identical bytes', opt, () => {
  const r = receipt(), root = mkdtempSync(join(tmpdir(), 'mvr-root-'));
  for (const f of ['tests/fixtures/mvr/rigs.json', 'shared/export/mvr.ts', 'scripts/mvr/requirements.txt', ...CHECKER_FILES, ...APP_RECORDS]) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    cpSync(join(ROOT, f), join(root, f));
  }
  assert.deepEqual(codes(r, root), []);
  rmSync(join(root, APP_RECORDS[0]));
  symlinkSync(join(ROOT, APP_RECORDS[0]), join(root, APP_RECORDS[0]));
  const c = codes(r, root);
  assert.ok(c.includes('digest-mismatch') && c.includes('record-unreadable'), c.join(', '));
});

test('a receipt with an escaping record path reads nothing outside root', opt, () => {
  const r = receipt();
  r.applicationRecords[0].path = '../outside.json';
  const c = codes(r);
  assert.ok(c.includes('bad-path') && c.includes('record-set') && !c.includes('record-unreadable'), c.join(', '));
});

test('a trusted commit is required to match; none in the receipt is refused', opt, () => {
  const sha = 'a'.repeat(40), r = receipt();
  const at = (doc, revision) => validateMvrReceipt(doc, { root: ROOT, archives, revision }).map((p) => p.code);
  assert.ok(at(r, sha).includes('revision-mismatch'));
  assert.deepEqual(at({ ...r, revision: sha }, sha), []);
  assert.ok(at({ ...r, revision: sha }, '').includes('revision-mismatch'));
});

test('an oversized rig archive fails its row before the parsers open it', opt, () => {
  receipt();
  const dir = mkdtempSync(join(tmpdir(), 'mvr-bomb-'));
  cpSync(archives, dir, { recursive: true });
  const script = join(dir, 'bomb.py');
  writeFileSync(script, `import sys, json, zipfile
sys.path.insert(0, ${JSON.stringify(join(ROOT, 'scripts/intelligence/domain/mvr'))})
import collect
from pathlib import Path
d = Path(sys.argv[1])
with zipfile.ZipFile(d / 'theatre.mvr', 'w', zipfile.ZIP_DEFLATED) as z: z.writestr('GeneralSceneDescription.xml', bytes(8 * 1024 * 1024))
def boom(*a): raise SystemExit('the parsers opened a refused archive')
collect.verify.verify = boom
rig = [r for r in json.loads((collect.ROOT / 'tests/fixtures/mvr/rigs.json').read_text()) if r['id'] == 'theatre']
print(collect.run_parser(d, rig)[0]['error'])
print(collect.judge('unknown-mode', KeyError('unrelated')))`);
  const run = spawnSync(PY, ['-I', script, dir], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ArchiveRefused: compression-ratio/);
  assert.match(run.stdout, /\(False, 'rejected for another reason: KeyError/);
});

test('shared envelope: one valid mvr record, bound to the archives, with no receiver claimed', opt, () => {
  const r = { ...receipt(), revision: 'a'.repeat(40) };
  const bind = (doc, extra = {}) => domainEnvelopes(Buffer.from(JSON.stringify(doc)), { testedSha: 'a'.repeat(40), measuredAt: '2026-12-23T12:00:00Z', archives, ...extra });
  const refused = (code) => (e) => e instanceof EnvelopeError && e.code === code;
  const [doc, ...rest] = bind(r);
  assert.equal(rest.length, 0);
  assert.deepEqual(validate('domain-receipt', doc), []);
  assert.deepEqual([doc.domain, doc.check, doc.outcome, doc.receiver, doc.environment.kind], ['mvr', 'mvr.parser-readback', 'passed', null, 'software']);
  assert.equal(doc.measurements.length, 5 + REQUIRED_CONTROLS.length);
  assert.equal(doc.inputs.filter((i) => i.role === 'archive').length, 5);
  assert.throws(() => bind(r, { archives: undefined }), refused('MISSING_INPUT'));
  assert.throws(() => bind(r, { testedSha: 'b'.repeat(40) }), refused('REVISION_MISMATCH'));
  const altered = structuredClone(r);
  altered.parserRows[0].mvrSha256 = '0'.repeat(64);
  assert.throws(() => bind(altered), refused('INVALID_PAYLOAD'));
});
