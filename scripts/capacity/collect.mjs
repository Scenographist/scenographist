#!/usr/bin/env node
// Runs the local workload matrix (#577) and writes one redacted result file.
//   node scripts/capacity/collect.mjs --out <file.json> [--browser <browser.json>]
// Local emulation only: no account, no network, no paid call. The file holds
// synthetic fixture names, counts and durations, and no ids, keys or addresses.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const out = option('--out');
if (!out) { console.error('usage: collect.mjs --out <file.json> [--browser <browser.json>]'); process.exit(2); }
const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' }).stdout.trim();
const version = (name) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version;

const dir = mkdtempSync(join(tmpdir(), 'workload-'));
try {
  const report = join(dir, 'report.json');
  const run = spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', 'worker/test/workload-matrix.test.ts', '--reporter=json', `--outputFile=${report}`], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  if (run.status !== 0) { console.error('The matrix failed; nothing was written. Run: npm run test:worker -- worker/test/workload-matrix.test.ts'); process.exit(1); }
  const tests = JSON.parse(readFileSync(report, 'utf8')).testResults.flatMap((file) => file.assertionResults);
  const projects = tests.filter((test) => test.title.includes(' project (')).map((test) => test.meta?.workload);
  if (projects.length !== 3 || projects.some((p) => !p)) { console.error('Expected three measured projects; nothing was written.'); process.exit(1); }
  const browser = option('--browser');
  writeFileSync(out, `${JSON.stringify({
    schema: 'scenographist.workload-matrix/v1',
    environment: 'local',
    // Changes that are not committed would make the revision a false label.
    revision: git('rev-parse', 'HEAD'), uncommittedChanges: git('status', '--porcelain', '--untracked-files=no') !== '',
    build: { node: process.version, workerd: version('workerd'), wrangler: version('wrangler'), vitest: version('vitest') },
    collectedAt: new Date().toISOString(),
    projects,
    browser: browser ? JSON.parse(readFileSync(browser, 'utf8')) : null,
  }, null, 1)}\n`);
  console.log(`${projects.length} projects written to ${out}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
