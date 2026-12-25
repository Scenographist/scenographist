// Tests for the CI sidecar (SCENO-INT-08, #588). Offline: the fixtures are the
// ones the #584/#585 adapters already use; the run identity is fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKERS } from '../ci/artifact-check.mjs';
import { parseArgs, runSidecar, summary } from './sidecar.mjs';
import { verifyArtifact } from './manifest.mjs';
import { validateTestEvents } from './test-events.mjs';
import { validateReceipt } from './browser-receipt.mjs';

const fx = (p) => fileURLToPath(new URL(`./fixtures/${p}`, import.meta.url));
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./sidecar.mjs', import.meta.url));
const SHA = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const REPO = 'Scenographist/scenographist';
const ENV = (job) => ({ PATH: process.env.PATH, GITHUB_RUN_ID: '555', GITHUB_RUN_ATTEMPT: '2', GITHUB_JOB: job, GITHUB_REPOSITORY: REPO });
const tmp = () => mkdtempSync(join(tmpdir(), 'sidecar-'));
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const vitest = (out, reports, env = ENV('validate')) => runSidecar('vitest', { out, name: 'intelligence-tests', sha: SHA, root: '/repo', report: reports }, env);
const e2e = (out, results = fx('browser-receipt/shard-1.results.json'), env = ENV('studio-e2e-shard')) =>
  runSidecar('e2e', { out, name: 'intelligence-e2e-1', sha: SHA, results, plan: fx('browser-receipt/plan.json'), shard: '1', approved: fx('browser-receipt/approved-skips.json'), report: [] }, env);
const trusted = (digest, name, job) => ({ digest, repository: REPO, testedSha: SHA, workflow: { path: '.github/workflows/ci.yml', runId: '555', runAttempt: 2, job }, artifact: { name } });

test('vitest: one test-events record per report, a manifest over them, and a digest that verifies', async () => {
  const out = join(tmp(), 'intelligence');
  const r = vitest(out, [`client=${fx('test-events/mixed.vitest.json')}`]);
  assert.equal(r.status, 0, JSON.stringify(r.steps));
  assert.deepEqual(readdirSync(out).sort(), ['manifest.json', 'test-events-client.json']);
  const doc = json(join(out, 'test-events-client.json'));
  assert.deepEqual(validateTestEvents(doc), []);
  assert.deepEqual(doc.run, { id: '555', attempt: 2, job: 'validate' });
  const v = await verifyArtifact(out, json(join(out, 'manifest.json')), trusted(r.digest, 'intelligence-tests', 'validate'));
  assert.equal(v.ok, true, JSON.stringify(v.problems));
});

test('vitest: a failing suite is content, not a sidecar failure (exit 0); a missing report is exit 1 and the rest still ships', () => {
  const report = json(fx('test-events/mixed.vitest.json'));
  assert.ok(report.numFailedTests > 0, 'the fixture has failures');
  const out = join(tmp(), 'i');
  const missing = join(tmp(), 'never-written.json');
  const r = vitest(out, [`client=${fx('test-events/mixed.vitest.json')}`, `worker=${missing}`]);
  assert.equal(r.status, 1);
  assert.deepEqual(r.steps.map((s) => [s.step, s.status]), [['test-events client', 0], ['test-events worker: no report', 2], ['manifest', 0]]);
  assert.deepEqual(readdirSync(out).sort(), ['manifest.json', 'test-events-client.json']);
});

test('vitest: no report at all writes nothing and exits 2 (so the upload is skipped)', () => {
  const out = join(tmp(), 'i');
  const r = vitest(out, [`worker=${join(tmp(), 'a.json')}`, `client=${join(tmp(), 'b.json')}`]);
  assert.equal(r.status, 2);
  assert.equal(r.digest, null);
  assert.deepEqual(readdirSync(out), []);
});

test('e2e: this slot\'s receipt and manifest; a failed shard is exit 1, as browser-receipt itself reports it', async () => {
  const out = join(tmp(), 'i');
  const r = e2e(out);
  assert.equal(r.status, 0, JSON.stringify(r.steps));
  assert.deepEqual(readdirSync(out).sort(), ['browser-receipt-1.json', 'manifest.json']);
  assert.deepEqual(validateReceipt(json(join(out, 'browser-receipt-1.json'))), []);
  assert.equal((await verifyArtifact(out, json(join(out, 'manifest.json')), trusted(r.digest, 'intelligence-e2e-1', 'studio-e2e-shard'))).ok, true);

  const results = json(fx('browser-receipt/shard-1.results.json'));
  const failed = JSON.parse(JSON.stringify(results).replace('"status":"passed"', '"status":"failed"').replace('"status":"expected"', '"status":"unexpected"'));
  const dir = tmp();
  writeFileSync(join(dir, 'results.json'), JSON.stringify(failed));
  const f = e2e(join(dir, 'i'), join(dir, 'results.json'));
  assert.equal(f.status, 1, JSON.stringify(f.steps));
  assert.equal(json(join(dir, 'i', 'browser-receipt-1.json')).outcome, 'failed');
});

test('no run identity: the manifest refuses, nothing is claimed (exit 2)', () => {
  const out = join(tmp(), 'i');
  const r = vitest(out, [`client=${fx('test-events/mixed.vitest.json')}`], { PATH: process.env.PATH });
  assert.equal(r.status, 2);
  assert.equal(r.digest, null);
  assert.ok(!readdirSync(out).includes('manifest.json'));
});

test('refuses a non-empty output directory, bad flags and bad report specs (exit 2, nothing written)', () => {
  const out = join(tmp(), 'i');
  mkdirSync(out);
  writeFileSync(join(out, 'stray.json'), '{}');
  assert.equal(vitest(out, [`client=${fx('test-events/mixed.vitest.json')}`]).status, 2);
  assert.deepEqual(readdirSync(out), ['stray.json']);
  for (const report of [['e2e=x'], ['client'], ['client=a=b'], []]) assert.equal(vitest(join(tmp(), 'i'), report).status, 2, String(report));
  assert.equal(runSidecar('vitest', { ...{ out: join(tmp(), 'i'), name: 'x', sha: 'HEAD', report: [] } }).status, 2);
  assert.equal(runSidecar('deploy', { out: join(tmp(), 'i'), name: 'x', sha: SHA, report: [] }).status, 2);
  assert.equal(e2e(join(tmp(), 'i'), fx('browser-receipt/shard-1.results.json'), {}).status, 2);
  assert.equal(parseArgs(['--out']), null);
  assert.equal(parseArgs(['--out', 'a', '--out', 'b']), null);
  assert.deepEqual(parseArgs(['--report', 'a', '--report', 'b', '--sha', SHA]), { report: ['a', 'b'], sha: SHA });
});

test('the summary and the records carry no report text: messages and stacks stay out', () => {
  const dir = tmp();
  const report = json(fx('test-events/mixed.vitest.json'));
  const CANARY = 'PRIVATE-CANARY sk_test_should_not_leak';
  for (const file of report.testResults) {
    file.message = CANARY;
    for (const a of file.assertionResults) a.failureMessages = [CANARY];
  }
  writeFileSync(join(dir, 'r.json'), JSON.stringify(report));
  const out = join(dir, 'i');
  const r = vitest(out, [`client=${join(dir, 'r.json')}`]);
  assert.equal(r.status, 0);
  for (const f of readdirSync(out)) assert.ok(!readFileSync(join(out, f), 'utf8').includes('CANARY'), f);
  const text = summary('intelligence-tests', r);
  assert.ok(!text.includes('CANARY'));
  assert.match(text, /Generation and upload do not affect this job or any required check/);
  assert.match(text, new RegExp(`Manifest digest: \`${r.digest}\``));
});

test('a test title that names an artifact-check marker is masked, so the check does not fail the job', () => {
  for (const title of ['refuses SYNTHETIC-SECRET-MARKER twice: SYNTHETIC-SECRET-MARKER', 'hides PRIVATE-CANARY', 'hides TOKEN-CANARY-PRIVATE', 'reads -----BEGIN PRIVATE KEY----- alone']) {
    const dir = tmp();
    const report = json(fx('test-events/mixed.vitest.json'));
    report.testResults.find((f) => f.assertionResults.length).assertionResults[0].title = title;
    writeFileSync(join(dir, 'r.json'), JSON.stringify(report));
    const out = join(dir, 'i');
    assert.equal(vitest(out, [`client=${join(dir, 'r.json')}`]).status, 0, title);
    const text = readFileSync(join(out, 'test-events-client.json'), 'utf8');
    assert.match(text, /\[REDACTED:/, title);
    for (const { id, re } of MARKERS) assert.ok(!re.test(text), `${id}: ${title}`);
  }
});

test('CLI: prints the digest, appends the job summary and exits with the sidecar status', () => {
  const dir = tmp();
  const sum = join(dir, 'summary.md');
  const run = (args, env) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...env, GITHUB_STEP_SUMMARY: sum }, encoding: 'utf8' });
  const ok = run(['vitest', '--out', join(dir, 'a'), '--name', 'intelligence-tests', '--sha', SHA, '--report', `client=${fx('test-events/mixed.vitest.json')}`, '--root', '/repo'], ENV('validate'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^manifest-digest=[0-9a-f]{64}$/m);
  const bad = run(['vitest', '--out', join(dir, 'b'), '--name', 'intelligence-tests', '--sha', SHA], ENV('validate'));
  assert.equal(bad.status, 2);
  const text = readFileSync(sum, 'utf8');
  assert.equal((text.match(/### Intelligence sidecar: intelligence-tests/g) ?? []).length, 2);
});

test('the CLI signals publish readiness only after a manifest is built, including advisory failures', (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (name, env) => {
    const out = join(dir, name);
    const outputs = join(dir, name + '.outputs');
    writeFileSync(outputs, '');
    const result = spawnSync(process.execPath, [
      SCRIPT, 'vitest', '--out', out, '--name', 'intelligence-tests', '--sha', SHA, '--root', '/repo',
      '--report', `client=${fx('test-events/mixed.vitest.json')}`, '--report', `worker=${join(dir, 'missing.json')}`,
    ], { env: { ...env, GITHUB_OUTPUT: outputs }, encoding: 'utf8' });
    return { status: result.status, files: readdirSync(out).sort(), outputs: readFileSync(outputs, 'utf8') };
  };

  assert.deepEqual(run('partial', ENV('validate')), {
    status: 1, files: ['manifest.json', 'test-events-client.json'], outputs: 'manifest-ready=true\n',
  });
  assert.deepEqual(run('unbound', { ...ENV('validate'), GITHUB_RUN_ID: '' }), {
    status: 2, files: ['test-events-client.json'], outputs: '',
  });
});

// Advisory generation and upload are isolated. The separate security guard remains required.
const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const job = (name) => {
  const start = ci.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, name);
  const next = ci.slice(start + 1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return ci.slice(start, next < 0 ? undefined : start + 1 + next);
};
const steps = (text) => text.split(/\n(?= {6}- )/).slice(1);

test('ci.yml: every sidecar step is always(), continue-on-error and time-bounded, in validate and studio-e2e-shard only', () => {
  const found = [];
  for (const name of ['validate', 'studio-e2e-shard']) {
    for (const step of steps(job(name)).filter((s) => s.includes('scripts/intelligence/sidecar.mjs'))) {
      assert.match(step, /^ {6}- if: always\(\)$|^ {8}if: always\(\)$/m, name);
      assert.match(step, /^ {8}continue-on-error: true$/m, name);
      assert.match(step, /^ {8}timeout-minutes: [1-5]$/m, name);
      found.push(name);
    }
  }
  assert.deepEqual(found, ['validate', 'studio-e2e-shard']);
  assert.equal((ci.match(/scripts\/intelligence\/sidecar\.mjs/g) ?? []).length, 2);
  for (const name of ['ci-gate', 'studio-e2e', 'changes', 'workflow-lint']) assert.ok(!job(name).includes('intelligence-'), name);
  assert.ok(!/pull_request_target|workflow_run|secrets\.|id-token: write/.test(ci));
});

test('ci.yml: the Vitest step is `npm test` spelled out, with only reporters added', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.test, 'npm run test:worker && npm run test:client');
  const line = ci.split('\n').find((l) => l.includes('npm run test:worker'));
  const parts = line.replace(/^ {6}- run: /, '').split(' && ');
  assert.deepEqual(parts.map((p) => p.split(' -- ')[0]), ['npm run test:worker', 'npm run test:client']);
  for (const [i, suite] of ['worker', 'client'].entries())
    assert.equal(parts[i].split(' -- ')[1], `--reporter=default --reporter=json --outputFile.json=test-results/vitest-${suite}.json`);
  assert.ok(!/^ {6}- run: npm test$/m.test(ci), 'the plain step was replaced, not duplicated');
});

/** Every RegExp metacharacter escaped, backslash included. */
const escapeRe = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

test('ci.yml: the sidecar uploads are separate artifacts; the existing ones keep their names and paths', () => {
  for (const [name, path] of [['khronos-validation', 'test-results/export-validation/*report.json'], ['studio-e2e-results-${{ matrix.shard }}', 'test-results/public-summary.json']])
    assert.match(ci, new RegExp(`name: ${escapeRe(name)}\n(?: +#.*\n)* +path: ${escapeRe(path)}\n`), name);
  assert.ok(ci.includes('name: intelligence-tests\n          path: test-results/intelligence/\n'));
  assert.ok(ci.includes('name: intelligence-e2e-${{ matrix.shard }}\n          path: test-results/intelligence/\n'));
});

test('ci.yml: both uploads need a built manifest and a clean mandatory guard, and transport failures are advisory', () => {
  for (const name of ['validate', 'studio-e2e-shard']) {
    const all = steps(job(name));
    const source = all.find((s) => s.includes('scripts/intelligence/sidecar.mjs'));
    assert.match(source, /^ {6}- id: intelligence-evidence$/m);
    const guard = all.find((s) => s.includes('artifact-check.mjs intelligence-'));
    assert.match(guard, /^ {6}- id: artifact-intelligence$/m);
    assert.match(guard, /^ {8}if: always\(\)$/m);
    assert.doesNotMatch(guard, /continue-on-error/);
    const upload = all.find((s) => s.includes('uses: actions/upload-artifact') && s.includes('path: test-results/intelligence/'));
    assert.match(upload, /if: always\(\) && steps\.intelligence-evidence\.outputs\.manifest-ready == 'true' && steps\.artifact-intelligence\.outputs\.safe == 'true'/);
    assert.match(upload, /^ {8}continue-on-error: true$/m);
    assert.match(upload, /^ {8}timeout-minutes: [1-5]$/m);
    assert.ok(all.indexOf(source) < all.indexOf(guard) && all.indexOf(guard) < all.indexOf(upload));
  }
});

test('deterministic: the same report gives the same record bytes and the same digest', () => {
  const a = join(tmp(), 'a');
  const b = join(tmp(), 'b');
  const r1 = vitest(a, [`client=${fx('test-events/mixed.vitest.json')}`]);
  const r2 = vitest(b, [`client=${fx('test-events/mixed.vitest.json')}`]);
  assert.equal(r1.digest, r2.digest);
  assert.equal(readFileSync(join(a, 'test-events-client.json'), 'utf8'), readFileSync(join(b, 'test-events-client.json'), 'utf8'));
});
