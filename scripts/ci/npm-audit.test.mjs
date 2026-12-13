// Outage versus finding for scripts/ci/npm-audit.mjs (#467).
// Run with `node --test scripts/ci/*.test.mjs` (no npm install needed).
// Synthetic data only: the "registry" is a server on 127.0.0.1 started by the
// test, and the vulnerable package and its advisory do not exist anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUDIT_ARGS, classify, stderrLines, summarize } from './npm-audit.mjs';

const SCRIPT = fileURLToPath(new URL('./npm-audit.mjs', import.meta.url));
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEP = 'example-vulnerable-dep';
const zero = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };
const report = (counts, vulnerabilities = {}) => JSON.stringify({ auditReportVersion: 2, vulnerabilities, metadata: { vulnerabilities: { ...zero, ...counts } } });
// The shape npm 10 prints when the advisory request cannot be made.
const outage = JSON.stringify({ message: 'request to http://127.0.0.1:9/-/npm/v1/security/audits/quick failed, reason: connect ECONNREFUSED 127.0.0.1:9', error: { summary: '', detail: '' } });

test('the threshold is unchanged: npm audit --audit-level=low', () => {
  assert.deepEqual(AUDIT_ARGS, ['audit', '--audit-level=low', '--json']);
});

test('clean report: available, zero findings, exit 0', () => {
  const r = classify({ status: 0, stdout: report({}) });
  assert.equal(r.kind, 'clean');
  assert.equal(r.exitCode, 0);
  const s = summarize(r);
  assert.match(s, /lookup: \*\*available\*\*/);
  assert.match(s, /Audit findings: \*\*0\*\*/);
  assert.match(s, /Job result: \*\*pass\*\*/);
});

test('finding: reported as a finding with the package named, npm status kept', () => {
  const r = classify({ status: 1, stdout: report({ high: 1, total: 1 }, { [DEP]: { name: DEP, severity: 'high' } }) });
  assert.equal(r.kind, 'findings');
  assert.equal(r.exitCode, 1);
  const s = summarize(r);
  assert.match(s, /lookup: \*\*available\*\*/);
  assert.match(s, /Audit findings: \*\*1\*\* \(critical 0, high 1, moderate 0, low 0, info 0\)/);
  assert.ok(s.includes('`example-vulnerable-dep` (high)'));
  assert.ok(!s.includes('unavailable'));
  assert.match(s, /Job result: \*\*fail\*\*/);
});

test('a low finding still fails (negative control for the threshold)', () => {
  const r = classify({ status: 1, stdout: report({ low: 1, total: 1 }, { [DEP]: { name: DEP, severity: 'low' } }) });
  assert.equal(r.kind, 'findings');
  assert.equal(r.exitCode, 1);
});

test('outage: reported as unavailable, not as a finding, and still a failure', () => {
  const r = classify({ status: 1, stdout: outage, stderr: 'npm error audit endpoint returned an error\n' });
  assert.equal(r.kind, 'unavailable');
  assert.equal(r.exitCode, 1);
  assert.equal(r.reason, 'ECONNREFUSED');
  const s = summarize(r);
  assert.match(s, /lookup: \*\*unavailable\*\* \(ECONNREFUSED/);
  assert.match(s, /Audit findings: \*\*not evaluated\*\*/);
  assert.ok(!/Audit findings: \*\*\d/.test(s), 'no finding count on an outage');
  assert.match(s, /Job result: \*\*fail\*\*/);
});

test('fail closed: no readable report is unavailable and never exit 0', () => {
  for (const input of [
    { status: 0, stdout: '' },
    { status: 0, stdout: 'not json' },
    { status: 0, stdout: '[]' },
    { status: 0, stdout: JSON.stringify({ metadata: { vulnerabilities: { total: 0 } } }) },
    { status: 0, stdout: outage },
    { status: null, stdout: '' },
    { status: null, stdout: '', spawnError: Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT' }) },
    { status: 1, stdout: '', stderr: 'npm error code ENOTFOUND\nnpm error network request failed\n' },
  ]) {
    const r = classify(input);
    assert.equal(r.kind, 'unavailable', JSON.stringify(input));
    assert.notEqual(r.exitCode, 0, JSON.stringify(input));
  }
  assert.equal(classify({ status: 1, stdout: '', stderr: 'npm error code ENOTFOUND\n' }).reason, 'ENOTFOUND');
  assert.equal(classify({ status: null, stdout: report({}) }).exitCode, 1, 'killed by a signal');
});

test('summary text cannot carry markup from registry output', () => {
  const r = classify({ status: 1, stdout: JSON.stringify({ message: 'E503 <img src=x> `|` \u0007', error: {} }) });
  const s = summarize(r);
  assert.ok(!/[<>\u0007]/.test(s.replace(/\*\*|`dependency-review`|`--audit-level=low`/g, '')));
});

test('the npm-audit job runs this wrapper, and only this', () => {
  const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  const job = ci.slice(ci.indexOf('\n  npm-audit:\n'), ci.indexOf('\n  workflow-lint:\n'));
  const runs = job.split('\n').filter((l) => /^\s*(-\s+)?run:/.test(l));
  assert.deepEqual(runs, ['      - run: node scripts/ci/npm-audit.mjs']);
  assert.ok(!/continue-on-error|\|\| *true/.test(job));
  // The wrapper needs a named Node: the job sets one up before the run step.
  assert.match(job, /\n {6}- uses: actions\/setup-node@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}node-version: 22\n/);
});

// The shape `npm audit --json` (npm 10) gives one vulnerable package.
const detailed = {
  [DEP]: {
    name: DEP,
    severity: 'high',
    isDirect: true,
    via: [{ source: 1, name: DEP, dependency: DEP, title: 'Synthetic advisory for a test', url: 'https://example.test/advisories/1', severity: 'high', range: '<=1.0.0' }],
    effects: [],
    range: '<=1.0.0',
    nodes: [`node_modules/${DEP}`],
    fixAvailable: { name: DEP, version: '2.0.0', isSemVerMajor: true },
  },
  'example-parent': { name: 'example-parent', severity: 'high', isDirect: false, via: [DEP], effects: [], range: '*', nodes: ['node_modules/example-parent'], fixAvailable: false },
};

test('finding: the summary carries what the plain command printed', () => {
  const s = summarize(classify({ status: 1, stdout: report({ high: 2, total: 2 }, detailed) }));
  assert.ok(s.includes('  - `example-vulnerable-dep` (high), direct dependency\n'));
  assert.ok(s.includes('    - affected range: `<=1.0.0`\n'));
  assert.ok(s.includes('    - advisory: Synthetic advisory for a test (`<=1.0.0`) https://example.test/advisories/1\n'));
  assert.ok(s.includes('    - path: node_modules/example-vulnerable-dep\n'));
  assert.ok(s.includes('    - fix: example-vulnerable-dep@2.0.0 (semver-major)\n'));
  assert.ok(s.includes('  - `example-parent` (high)\n'));
  assert.ok(s.includes('    - through: example-vulnerable-dep\n'));
  assert.ok(s.includes('    - fix: none\n'));
  // A range is shown as a code span and cannot close it or carry markup.
  const odd = summarize(classify({ status: 1, stdout: report({ high: 1, total: 1 }, { [DEP]: { name: DEP, severity: 'high', range: '>=1.0.0 <2.0.0 || `</code><img src=x>' } }) }));
  assert.ok(odd.includes('    - affected range: `>=1.0.0 <2.0.0 || <code><img src=x>`\n'));
  assert.ok(summarize(classify({ status: 1, stdout: report({ low: 1, total: 1 }, { [DEP]: { name: DEP, severity: 'low', fixAvailable: true } }) })).includes('    - fix: available (npm audit fix)\n'));
});

test('finding: an advisory link is printed only when it is a plain https URL', () => {
  for (const url of ['javascript:alert(1)', 'http://example.test/a', 'https://example.test/a b', 'https://example.test/<img>', 'https://example.test/a)[x](https://example.test/b', 42]) {
    const s = summarize(classify({ status: 1, stdout: report({ high: 1, total: 1 }, { [DEP]: { name: DEP, severity: 'high', via: [{ title: 'T', url }] } }) }));
    assert.ok(s.includes('    - advisory: T\n'), String(url));
    assert.ok(!s.includes('example.test'), String(url));
  }
});

test('outage: npm stderr reaches the job log, one prefixed line each', () => {
  const r = classify({ status: 1, stdout: '', stderr: 'npm error code E503\nnpm error 503 Service Unavailable - POST http://127.0.0.1:9/-/npm/v1/security/advisories/bulk\n::error::injected\n\u001b[31mred\u001b[0m\n' });
  assert.equal(r.kind, 'unavailable');
  assert.deepEqual(stderrLines(r.stderr), ['npm stderr: npm error code E503', 'npm stderr: npm error 503 Service Unavailable - POST http://127.0.0.1:9/-/npm/v1/security/advisories/bulk', 'npm stderr: ::error::injected', 'npm stderr:  [31mred [0m']);
  assert.equal(stderrLines(Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')).length, 60);
  assert.deepEqual(stderrLines(''), []);
});

// ---- the real CLI against a synthetic registry on 127.0.0.1 ---------------

/** A project whose lockfile names one synthetic dependency; nothing is installed. */
function project() {
  const dir = mkdtempSync(join(tmpdir(), 'npm-audit-test-'));
  const pkg = { name: 'example-project', version: '1.0.0', private: true, dependencies: { [DEP]: '1.0.0' } };
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  writeFileSync(
    join(dir, 'package-lock.json'),
    JSON.stringify({
      name: pkg.name,
      version: pkg.version,
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': pkg,
        [`node_modules/${DEP}`]: { version: '1.0.0', resolved: `http://127.0.0.1/${DEP}/-/${DEP}-1.0.0.tgz`, integrity: `sha512-${'A'.repeat(86)}==` },
      },
    }),
  );
  return dir;
}

function cli(cwd, registry) {
  const summaryFile = join(cwd, 'summary.md');
  writeFileSync(summaryFile, '');
  const env = { ...process.env, GITHUB_STEP_SUMMARY: summaryFile, npm_config_cache: join(cwd, 'cache'), npm_config_update_notifier: 'false' };
  for (const key of Object.keys(env)) if (/^(https?|no|all)_proxy$/i.test(key) || /^npm_config_(https?_)?proxy$/i.test(key)) delete env[key];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, `--registry=${registry}`, '--fetch-retries=0', '--offline=false'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, summary: readFileSync(summaryFile, 'utf8'), stdout, stderr }));
  });
}

async function withRegistry(handler, fn) {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => handler(req, res));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dir = project();
  try {
    return await fn(dir, `http://127.0.0.1:${server.address().port}/`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

const json = (res, code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
const advisory = { id: 1, url: 'https://example.test/advisories/1', title: 'Synthetic advisory for a test', severity: 'high', vulnerable_versions: '<=1.0.0' };
const packument = { name: DEP, 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': { name: DEP, version: '1.0.0', dist: { tarball: `http://127.0.0.1/${DEP}/-/${DEP}-1.0.0.tgz` } } } };

test('CLI: a registry that answers 503 is an outage, not a finding', async () => {
  const { status, summary, stderr } = await withRegistry((req, res) => json(res, 503, { error: 'synthetic outage' }), cli);
  assert.notEqual(status, 0);
  assert.match(summary, /lookup: \*\*unavailable\*\*/);
  assert.match(summary, /Audit findings: \*\*not evaluated\*\*/);
  // npm's own account of the failure is in the job log.
  assert.match(stderr, /^npm stderr: npm (error|ERR!) /m);
  assert.ok(stderr.includes('nothing was audited'));
});

test('CLI: a known-vulnerable test dependency is a finding, not an outage', async () => {
  const { status, summary, stdout } = await withRegistry((req, res) => {
    if (req.method === 'POST' && req.url.endsWith('/security/advisories/bulk')) return json(res, 200, { [DEP]: [advisory] });
    if (req.method === 'GET' && req.url === `/${DEP}`) return json(res, 200, packument);
    return json(res, 404, { error: 'not found' });
  }, cli);
  assert.equal(status, 1);
  assert.match(summary, /lookup: \*\*available\*\*/);
  assert.match(summary, /Audit findings: \*\*1\*\* \(critical 0, high 1, moderate 0, low 0, info 0\)/);
  assert.ok(summary.includes('`example-vulnerable-dep` (high)'));
  // The job log (stdout) has the advisory itself, not only the package name.
  assert.equal(stdout.trim(), summary.trim());
  assert.ok(stdout.includes('    - advisory: Synthetic advisory for a test (`<=1.0.0`) https://example.test/advisories/1\n'));
  assert.ok(stdout.includes('    - path: node_modules/example-vulnerable-dep\n'));
});

test('CLI: the same dependency with no advisory is clean (negative control)', async () => {
  const { status, summary } = await withRegistry((req, res) => {
    if (req.method === 'POST' && req.url.endsWith('/security/advisories/bulk')) return json(res, 200, {});
    return json(res, 404, { error: 'not found' });
  }, cli);
  assert.equal(status, 0);
  assert.match(summary, /lookup: \*\*available\*\*/);
  assert.match(summary, /Audit findings: \*\*0\*\*/);
});
