#!/usr/bin/env node
// Runs the advisory visual checks on a Mac with Apple silicon and writes a receipt (#477).
//
//   node scripts/ci/visual-qualification.mjs --out <receipt.json> [--budget]
//
// Two runs of the same commit: the snapshots as they are, which must all match,
// and again with one element of each view moved by one CSS pixel, which must fail
// every snapshot by its pixels. --budget adds the 500-object budget, which holds
// only on the reference Mac described in docs/ci.md.
//
// The receipt is plain JSON and unsigned: it records a run and does not prove one.
//
// Exit 0: verified. 1: ran and not verified. 2: refused, no receipt written.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { release } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA = 'sceno.ci.visual-qualification/v1';
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SNAPSHOTS = 'tests/advisory/visual.spec.ts-snapshots';
const RESULTS = 'test-results/results.json';

/** One row per test in a Playwright JSON report: its title, final status, and how many pixels differed. */
export function rows(report) {
  const out = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) for (const t of spec.tests ?? []) {
      const last = t.results?.at(-1);
      // Only the failure itself: the call log also counts pixels between two unstable frames.
      const text = (last?.errors ?? []).map((e) => (e.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').split(/^\s*Call log:/m)[0]).join('\n');
      // Another size is not what one moved pixel gives, though Playwright then counts pixels too.
      const pixels = /toHaveScreenshot/.test(text) && !/Expected an image/.test(text) ? /(\d+) pixels \(ratio [\d.]+ of all image pixels\) are different/.exec(text) : null;
      const attached = (last?.attachments ?? []).find((a) => a.name === 'scene-measurements')?.body;
      out.push({ title: spec.title, status: last?.status ?? 'not-run', attempts: t.results?.length ?? 0, browser: t.annotations?.find((a) => a.type === 'browser')?.description ?? null, errors: last?.errors?.length ?? 0, pixels: pixels ? Number(pixels[1]) : null, ...(attached ? { measured: JSON.parse(Buffer.from(attached, 'base64').toString('utf8')) } : {}) });
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report?.suites ?? []) walk(suite);
  return out.sort((a, b) => (a.title < b.title ? -1 : 1));
}

/** One Playwright run: its exit code, the errors outside any test, and its rows. An absent or broken report has neither. */
export function readRun(path, exit) {
  try {
    const report = JSON.parse(readFileSync(path, 'utf8'));
    return { exit, runErrors: Array.isArray(report.errors) ? report.errors.length : null, rows: rows(report) };
  } catch { return { exit, runErrors: null, rows: [] }; }
}

/** The environment of a run, without what makes Playwright use another browser or write its report elsewhere. */
export const runEnv = (env, over) => ({ ...Object.fromEntries(Object.entries(env).filter(([name]) => !/^(PLAYWRIGHT_|PW_|PWTEST|PWDEBUG|SELENIUM_)/.test(name))), SCENOGRAPHIST_VISUAL_SHIFT: '', SCENOGRAPHIST_ADVISORY_BUDGET: '', ...over });

/** Decides from the runs and the machine alone. `views` is how many baselines the commit holds, `browser` the version Playwright installs. */
export function judge({ views, machine, browser, runs }) {
  const problems = [];
  const { normal, shifted, budget } = Object.fromEntries(Object.entries(runs).map(([name, run]) => [name, run?.rows]));
  // Playwright ends with 0 when all is well and 1 when a test failed. A crash, or an error in setup or teardown, is neither run.
  for (const [name, run] of Object.entries(runs)) {
    const expected = name === 'shifted' ? 1 : 0;
    if (run.exit !== expected) problems.push(`the ${name} run ended with ${run.exit}, not ${expected}`);
    if (run.runErrors !== 0) problems.push(run.runErrors === null ? `the ${name} run left no readable report` : `the ${name} run had errors outside its tests`);
    for (const row of run.rows) if (row.attempts !== 1) problems.push(`"${row.title}" ran ${row.attempts} times in the ${name} run`);
  }
  // The tests report the version they ran in.
  for (const row of [...normal, ...shifted]) if (!browser || row.browser !== browser) problems.push(`"${row.title}" ran in browser ${row.browser}, not ${browser}`);
  for (const fact of ['chip', 'model', 'macos', 'virtual']) if (machine?.[fact] == null || machine[fact] === '') problems.push(`the machine did not give its ${fact}`);
  const titles = (list) => JSON.stringify(list.map((r) => r.title));
  if (!views || normal.length !== views) problems.push(`the snapshots ran ${normal.length} of ${views} views`);
  if (new Set(normal.map((r) => r.title)).size !== normal.length) problems.push('a view ran twice');
  for (const r of normal) if (r.status !== 'passed') problems.push(`"${r.title}" does not match its snapshot run: ${r.status}`);
  if (titles(shifted) !== titles(normal)) problems.push('the one-pixel control ran other views');
  // A server that did not start fails too. Only a pixel difference shows the control works.
  for (const r of shifted) if (r.status !== 'failed' || r.errors !== 1 || !(r.pixels > 0)) problems.push(`"${r.title}" did not fail by its pixels when moved: ${r.status}`);
  if (budget) {
    const m = budget[0]?.measured;
    if (budget.length !== 1 || budget[0].status !== 'passed' || !m?.budget) problems.push('the budget run did not pass');
    else if (m.controlCeilingMs !== m.budget.frameP95Ms || !(m.slowedControlMs > m.budget.frameP95Ms)) problems.push('the slowed control did not exceed the budget');
  }
  return {
    verdict: problems.length ? 'not-verified' : 'verified',
    criteria: { onePixelChangeFails: problems.length ? null : true, slowedControlFailsBudget: problems.length || !budget ? null : true },
    problems,
  };
}

const text = (command, ...args) => {
  try { return execFileSync(command, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
};
const refuse = (message) => { console.error(`visual-qualification: ${message}`); process.exit(2); };

/** Why this machine or checkout cannot give the evidence, or null. */
export function refusal({ platform, arch, dirty, commit }) {
  if (platform !== 'darwin' || arch !== 'arm64') return `this needs a Mac with Apple silicon, not ${platform} ${arch}`;
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) return 'this is not a Git checkout';
  if (dirty !== '') return 'the checkout has changes, so the result would not belong to its commit';
  return null;
}

function main(args) {
  const at = args.indexOf('--out');
  const withBudget = args.includes('--budget');
  if (at < 0 || !args[at + 1] || args.length !== 2 + (withBudget ? 1 : 0)) refuse('usage: --out <receipt.json> [--budget]');
  const out = resolve(args[at + 1]);
  const state = () => ({ platform: process.platform, arch: process.arch, commit: text('git', 'rev-parse', 'HEAD'), dirty: text('git', 'status', '--porcelain', '--untracked-files=all') });
  const start = state(), why = refusal(start);
  if (why) refuse(why);
  if (existsSync(out)) refuse('the receipt file already exists');
  if (!existsSync(dirname(out))) refuse('the folder for the receipt does not exist');

  const run = (project, env) => {
    rmSync(join(ROOT, RESULTS), { force: true }); // an older report must not be read as this run's
    // --update-snapshots=none: a missing baseline fails instead of being written.
    const r = spawnSync('npx', ['playwright', 'test', '-c', 'playwright.advisory.config.ts', `--project=${project}`, '--update-snapshots=none', '--retries=0'], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'], env: runEnv(process.env, env) });
    return readRun(join(ROOT, RESULTS), r.status);
  };
  const startedAt = new Date().toISOString();
  const normal = run('visual-macos-arm64', {});
  const shifted = run('visual-macos-arm64', { SCENOGRAPHIST_VISUAL_SHIFT: '1' });
  const budget = withBudget ? run('scene-measurement', { SCENOGRAPHIST_ADVISORY_BUDGET: '1' }) : null;

  const end = state();
  if (end.commit !== start.commit || end.dirty !== '') refuse('the checkout changed during the run');
  const files = readdirSync(join(ROOT, SNAPSHOTS)).filter((f) => f.endsWith('-visual-macos-arm64-darwin.png')).sort();
  // Taken from the machine itself. A hosted runner is a virtual Mac, which kern.hv_vmm_present reports.
  const machine = { platform: process.platform, arch: process.arch, chip: text('sysctl', '-n', 'machdep.cpu.brand_string'), model: text('sysctl', '-n', 'hw.model'), virtual: { 0: false, 1: true }[text('sysctl', '-n', 'kern.hv_vmm_present')] ?? null, macos: text('sw_vers', '-productVersion'), kernel: release() };
  const runs = { normal, shifted, ...(budget ? { budget } : {}) };
  const json = (path) => JSON.parse(readFileSync(join(ROOT, 'node_modules', path), 'utf8'));
  const browser = json('playwright-core/browsers.json').browsers.find((b) => b.name === 'chromium')?.browserVersion ?? null;
  const decided = judge({ views: files.length, machine, browser, runs });
  const env = process.env;
  const receipt = {
    schema: SCHEMA, commit: start.commit, startedAt, finishedAt: new Date().toISOString(),
    machine,
    run: env.GITHUB_ACTIONS === 'true' ? { repository: env.GITHUB_REPOSITORY, id: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT) } : null,
    playwright: json('@playwright/test/package.json').version,
    // The version Playwright installs. Each row below has the one that ran.
    expectedBrowser: browser,
    snapshots: files.map((f) => ({ path: relative(ROOT, join(ROOT, SNAPSHOTS, f)), sha256: createHash('sha256').update(readFileSync(join(ROOT, SNAPSHOTS, f))).digest('hex') })),
    ...decided,
    runs,
  };
  writeFileSync(out, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  console.log(`${decided.verdict} at ${start.commit}`);
  for (const p of decided.problems) console.log(`- ${p}`);
  process.exitCode = decided.verdict === 'verified' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
