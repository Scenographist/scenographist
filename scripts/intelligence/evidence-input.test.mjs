import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = 'Scenographist/scenographist';
const sha = 'a'.repeat(40);
const env = { PATH: process.env.PATH, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: '503', GITHUB_RUN_ATTEMPT: '1', GITHUB_JOB: 'validate' };
const pathFor = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const run = (script, ...argv) => spawnSync(process.execPath, [pathFor(`./${script}.mjs`), ...argv], { env, encoding: 'utf8', timeout: 10_000 });
function temp(t) {
  const directory = mkdtempSync(join(tmpdir(), 'sceno-evidence-input-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
const events = (input, output) => run('test-events', input, output, '--suite', 'client', '--sha', sha, '--root', '/repo');
const report = () => JSON.parse(readFileSync(pathFor('./fixtures/test-events/mixed.vitest.json'), 'utf8'));

test('the Vitest evidence writer redacts a credential in a title before persisting or computing its identity', (t) => {
  const dir = temp(t);
  const input = join(dir, 'input.json');
  const output = join(dir, 'events.json');
  const first = report();
  const title = (tail) => `uses test credential ${['gh', 'p_', tail.repeat(36)].join('')}`;
  first.testResults[0].assertionResults[0].title = title('Z');
  writeFileSync(input, JSON.stringify(first));
  assert.equal(events(input, output).status, 0);
  const before = readFileSync(output, 'utf8');
  assert.equal(before.includes(title('Z')), false);
  assert.ok(before.includes('[REDACTED:github-token]'));
  first.testResults[0].assertionResults[0].title = title('Y');
  writeFileSync(input, JSON.stringify(first));
  assert.equal(events(input, output).status, 0);
  assert.equal(readFileSync(output, 'utf8'), before);
});

test('the Vitest evidence reader refuses invalid UTF-8 instead of replacing bytes in a test title', (t) => {
  const dir = temp(t);
  const input = join(dir, 'input.json');
  const output = join(dir, 'events.json');
  const r = report();
  r.testResults[0].assertionResults[0].title = 'FIXTURE_TITLE';
  const [before, after] = JSON.stringify(r).split('FIXTURE_TITLE');
  writeFileSync(input, Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)]));
  assert.equal(events(input, output).status, 2);
  assert.equal(existsSync(output), false);
});

test('the browser CLI reports an oversized raw report as unavailable without copying it', (t) => {
  const dir = temp(t);
  const input = join(dir, 'oversized.json');
  const output = join(dir, 'receipt.json');
  writeFileSync(input, '');
  truncateSync(input, 64 * 1024 * 1024 + 1);
  const result = run('browser-receipt', 'receipt', input, output, '--plan', pathFor('./fixtures/browser-receipt/plan.json'), '--shard', '1', '--sha', sha);
  assert.equal(result.status, 1, result.stderr);
  const receipt = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(receipt.outcome, 'unavailable');
  assert.equal(receipt.check.ok, false);
  assert.equal(receipt.check.problems[0].reason, 'report-too-large');
});

test('an on-disk manifest with a duplicate field cannot verify against an otherwise matching trusted digest', (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, 'report.json'), '{}\n');
  const build = run('manifest', 'build', dir, '--name', 'evidence', '--sha', sha);
  assert.equal(build.status, 0, build.stderr);
  const digest = /^manifest-digest=([0-9a-f]{64})/m.exec(build.stdout)?.[1];
  assert.ok(digest);
  const verify = () => run('manifest', 'verify', dir, '--name', 'evidence', '--sha', sha, '--run', '503', '--attempt', '1', '--job', 'validate', '--digest', digest);
  assert.equal(verify().status, 0);
  const path = join(dir, 'manifest.json');
  const manifest = readFileSync(path, 'utf8');
  writeFileSync(path, manifest.replace(/^\{/, `{ "repository": "${repo}",`));
  assert.equal(verify().status, 1);
});

test('a valid Playwright report can contain large with-screenshot fields and escaped diagnostic controls', (t) => {
  const dir = temp(t);
  const input = join(dir, 'report.json');
  const output = join(dir, 'receipt.json');
  const raw = JSON.parse(readFileSync(pathFor('./fixtures/browser-receipt/shard-1.results.json'), 'utf8'));
  raw.errors = [{ message: '\u001b[31mreporter-only diagnostic\r\n' }];
  raw.attachments = [{ body: 'A'.repeat(256 * 1024 + 1) }];
  writeFileSync(input, JSON.stringify(raw));
  const result = run('browser-receipt', 'receipt', input, output, '--plan', pathFor('./fixtures/browser-receipt/plan.json'), '--approved', pathFor('./fixtures/browser-receipt/approved-skips.json'), '--shard', '1', '--sha', sha);
  assert.equal(result.status, 0, result.stderr);
  const receipt = readFileSync(output, 'utf8');
  assert.ok(JSON.parse(receipt).check.ok);
  assert.doesNotMatch(receipt, /reporter-only diagnostic|attachments/);
});

test('a shard plan with duplicate identity fields cannot yield a verified receipt', (t) => {
  const dir = temp(t);
  const plan = join(dir, 'plan.json');
  const output = join(dir, 'receipt.json');
  const original = readFileSync(pathFor('./fixtures/browser-receipt/plan.json'), 'utf8');
  writeFileSync(plan, original.replace(/^\{/, `{ "total": ${JSON.parse(original).total},`));
  const result = run('browser-receipt', 'receipt', pathFor('./fixtures/browser-receipt/shard-1.results.json'), output, '--plan', plan, '--approved', pathFor('./fixtures/browser-receipt/approved-skips.json'), '--shard', '1', '--sha', sha);
  assert.equal(result.status, 1, result.stderr);
  const receipt = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(receipt.shard, null);
  assert.equal(receipt.check.ok, false);
});
