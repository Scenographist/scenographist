#!/usr/bin/env node
// Advisory build-size report (#497, audit item B115); see docs/ci.md.
//
// Reads the Vite manifest (.vite/manifest.json, written by `vite build
// --manifest` into a scratch directory, so the deployed dist/public is
// unchanged) and reports, per route entry, what loads at startup (the static
// import closure) apart from what loads lazily (reached through a dynamic
// import). A file shared by several chunks or routes is counted once per
// bucket. Raw and gzip sizes are reported separately, for the client and for
// the Worker dry-run bundle.
//
// The comparison with a base report flags a metric only when it grew by more
// than BOTH 8 KiB and 2%. It is advisory: every subcommand exits 0, whatever
// the input, and says in the summary what it could not do.
//
//   node scripts/ci/build-size.mjs measure --client DIR [--worker DIR] --out FILE
//   node scripts/ci/build-size.mjs compare --head FILE [--base FILE]
//   node scripts/ci/build-size.mjs ci      (BASE_SHA=<commit> builds both sides;
//                                           on a pull request the base is the
//                                           first parent of the merge commit)

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA = 1;
/** Flag only growth above both: more than 8 KiB and more than 2%. */
export const THRESHOLDS = { bytes: 8 * 1024, ratio: 0.02 };
/**
 * Route entries: the manifest keys of the lazily loaded page modules a route
 * needs on top of the HTML entry (client/src/App.tsx). Landing is the entry alone.
 */
/**
 * Time budget of the `ci` subcommand for both builds, in ms. The step in
 * ci.yml is bounded one minute above it (cleanup has its own 30 s bound), so
 * the step cannot use up the 35-minute bound of the `validate` job.
 */
export const BUDGET_MS = 2 * 60_000;
/** The budget in ms: BUILD_SIZE_BUDGET_MS when it is a number, else BUDGET_MS. */
export function budgetMs(env = process.env) {
  const given = env.BUILD_SIZE_BUDGET_MS;
  const n = given === undefined || given === '' ? NaN : Number(given);
  return Number.isFinite(n) && n >= 0 ? n : BUDGET_MS;
}
export const ROUTES = {
  landing: [],
  studio: ['src/pages/studio.tsx'],
  review: ['src/pages/review.tsx'],
};

// ---- manifest analysis (pure) ----------------------------------------------

function closure(manifest, seeds, edges, blocked = new Set()) {
  const seen = new Set();
  const queue = [...seeds].filter((k) => manifest[k] && !blocked.has(k));
  while (queue.length) {
    const key = queue.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    for (const edge of edges) {
      for (const next of manifest[key][edge] ?? []) {
        if (manifest[next] && !seen.has(next) && !blocked.has(next)) queue.push(next);
      }
    }
  }
  return seen;
}

/**
 * The emitted files of a set of manifest keys, each once: the chunk file, its
 * CSS, and the scripts it loads by address, such as the PDF reader's worker.
 */
function filesOf(manifest, keys) {
  const files = new Set();
  for (const key of keys) {
    const chunk = manifest[key];
    if (typeof chunk.file === 'string') files.add(chunk.file);
    for (const css of chunk.css ?? []) files.add(css);
    for (const asset of chunk.assets ?? []) if (/\.m?js$/.test(asset)) files.add(asset);
  }
  return files;
}

function bucket(files, sizes, problems) {
  const list = [...files].sort().map((file) => {
    const size = sizes[file];
    if (!size) problems.push(`manifest names ${file}, which is not in the build output`);
    return { file, raw: size?.raw ?? 0, gzip: size?.gzip ?? 0 };
  });
  return {
    files: list.length,
    raw: list.reduce((n, f) => n + f.raw, 0),
    gzip: list.reduce((n, f) => n + f.gzip, 0),
    list,
  };
}

/**
 * Splits each route into startup and lazy files.
 *   startup: the HTML entries and the route's page modules, with everything
 *            they import statically;
 *   lazy:    whatever those chunks can load through a dynamic import (and its
 *            imports in turn), without walking into another route's page
 *            module, minus the startup files.
 * `sizes` maps an emitted file name to { raw, gzip }.
 */
export function analyze(manifest, sizes, routes = ROUTES) {
  const problems = [];
  const entries = Object.keys(manifest).filter((k) => manifest[k]?.isEntry).sort();
  if (!entries.length) problems.push('the manifest has no entry chunk');
  const out = {};
  for (const [name, pages] of Object.entries(routes)) {
    const missing = pages.filter((k) => !manifest[k]);
    for (const k of missing) problems.push(`route ${name}: ${k} is not in the manifest; measured without it`);
    const roots = [...entries, ...pages.filter((k) => manifest[k])];
    const otherPages = new Set(Object.entries(routes).flatMap(([n, ks]) => (n === name ? [] : ks)).filter((k) => !roots.includes(k)));
    const startupKeys = closure(manifest, roots, ['imports']);
    const lazySeeds = [...startupKeys].flatMap((k) => manifest[k].dynamicImports ?? []).filter((k) => !startupKeys.has(k));
    const lazyKeys = closure(manifest, lazySeeds, ['imports', 'dynamicImports'], new Set([...otherPages, ...startupKeys]));
    const startupFiles = filesOf(manifest, startupKeys);
    const lazyFiles = new Set([...filesOf(manifest, lazyKeys)].filter((f) => !startupFiles.has(f)));
    out[name] = {
      roots,
      resolved: missing.length === 0 && entries.length > 0,
      startup: bucket(startupFiles, sizes, problems),
      lazy: bucket(lazyFiles, sizes, problems),
    };
  }
  return { routes: out, problems: [...new Set(problems)] };
}

// ---- measuring a build on disk ---------------------------------------------

function walk(dir, skip = () => false, base = dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = join(dir, entry.name);
    const rel = relative(base, full).split(sep).join('/');
    if (skip(rel)) continue;
    if (entry.isDirectory()) walk(full, skip, base, acc);
    else if (entry.isFile()) acc.push(rel);
  }
  return acc;
}

function sizesOf(dir, files) {
  const sizes = {};
  for (const file of files) {
    const bytes = readFileSync(join(dir, file));
    sizes[file] = { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
  }
  return sizes;
}

const sum = (sizes, keep = () => true) => {
  const files = Object.keys(sizes).filter(keep);
  return { files: files.length, raw: files.reduce((n, f) => n + sizes[f].raw, 0), gzip: files.reduce((n, f) => n + sizes[f].gzip, 0) };
};

/** Builds a report from a client build directory (with .vite/manifest.json) and, optionally, a Worker dry-run outdir. */
export function measure({ clientDir, workerDir, routes = ROUTES, commit = null }) {
  // The manifest is build metadata, not something a browser downloads.
  const sizes = sizesOf(clientDir, walk(clientDir, (rel) => rel === '.vite'));
  const manifest = JSON.parse(readFileSync(join(clientDir, '.vite', 'manifest.json'), 'utf8'));
  const { routes: perRoute, problems } = analyze(manifest, sizes, routes);
  const report = {
    schema: SCHEMA,
    commit,
    client: {
      total: sum(sizes),
      code: sum(sizes, (f) => /\.(js|mjs|css)$/.test(f)),
      routes: perRoute,
    },
    worker: null,
    problems,
  };
  if (workerDir) {
    // Source maps and wrangler's README are not part of the uploaded bundle.
    const files = walk(workerDir, (rel) => rel.endsWith('.map') || rel === 'README.md');
    if (files.length) report.worker = sum(sizesOf(workerDir, files));
    else report.problems.push('the Worker dry-run directory has no bundle');
  }
  return report;
}

// ---- comparison (pure) -----------------------------------------------------

/** The compared metrics of a report, in display order: [name, { raw, gzip }]. */
export function metrics(report) {
  const rows = [];
  const client = report?.client;
  if (client?.total) rows.push(['client: all files', client.total]);
  if (client?.code) rows.push(['client: JS and CSS', client.code]);
  for (const [name, route] of Object.entries(client?.routes ?? {})) {
    if (route?.startup) rows.push([`${name}: startup`, route.startup]);
    if (route?.lazy) rows.push([`${name}: lazy`, route.lazy]);
  }
  if (report?.worker) rows.push(['worker: dry-run bundle', report.worker]);
  return rows;
}

const usable = (report) => report && typeof report === 'object' && report.schema === SCHEMA && report.client && typeof report.client === 'object';
const isSize = (n) => Number.isFinite(n) && n >= 0;

/** Growth is flagged only when it is above both thresholds (strictly). */
export function exceeds(base, head, thresholds = THRESHOLDS) {
  const delta = head - base;
  return delta > thresholds.bytes && delta > base * thresholds.ratio;
}

/**
 * Compares two reports. Never throws on a missing or unreadable base: the
 * result is then { status: 'no comparison', reason }.
 */
export function compare(head, base, thresholds = THRESHOLDS) {
  if (!usable(head)) return { status: 'no report', reason: 'the head report is missing or unreadable', rows: [], flagged: [] };
  if (base == null) return { status: 'no comparison', reason: 'no base report', rows: [], flagged: [] };
  if (!usable(base)) return { status: 'no comparison', reason: 'the base report is unreadable or from another schema', rows: [], flagged: [] };
  const before = new Map(metrics(base));
  const rows = [];
  for (const [metric, now] of metrics(head)) {
    const was = before.get(metric);
    for (const kind of ['raw', 'gzip']) {
      if (!was || !isSize(was[kind]) || !isSize(now[kind])) {
        rows.push({ metric, kind, base: null, head: isSize(now[kind]) ? now[kind] : null, delta: null, percent: null, flagged: false });
        continue;
      }
      const delta = now[kind] - was[kind];
      rows.push({
        metric,
        kind,
        base: was[kind],
        head: now[kind],
        delta,
        percent: was[kind] > 0 ? (delta / was[kind]) * 100 : null,
        flagged: exceeds(was[kind], now[kind], thresholds),
      });
    }
  }
  return { status: 'compared', reason: null, rows, flagged: rows.filter((r) => r.flagged) };
}

// ---- summary ---------------------------------------------------------------

const num = (n) => (n == null ? 'n/a' : n.toLocaleString('en-US'));
const signed = (n) => (n == null ? 'n/a' : `${n > 0 ? '+' : ''}${n.toLocaleString('en-US')}`);
const pct = (p) => (p == null ? 'n/a' : `${p > 0 ? '+' : ''}${p.toFixed(2)}%`);

export function summarize(head, result, notes = []) {
  const lines = ['### Build size (advisory, never fails the job)', ''];
  if (result.status === 'no report') {
    lines.push(`No report: ${result.reason}.`);
  } else if (result.status === 'no comparison') {
    lines.push(`**No comparison**: ${result.reason}. Sizes of this build, in bytes:`, '', '| Metric | Files | Raw | Gzip |', '|---|---:|---:|---:|');
    for (const [metric, v] of metrics(head)) lines.push(`| ${metric} | ${num(v.files)} | ${num(v.raw)} | ${num(v.gzip)} |`);
  } else {
    const kib = THRESHOLDS.bytes / 1024;
    const rule = `more than ${kib} KiB and more than ${THRESHOLDS.ratio * 100}%`;
    lines.push(
      result.flagged.length
        ? `**${result.flagged.length} metric(s) grew by ${rule}** (marked "yes"). Advisory only.`
        : `No metric grew by ${rule}.`,
      '',
      `Base ${base7(result.baseCommit)} against head ${base7(head.commit)}, in bytes. A shared file is counted once per row.`,
      '',
      '| Metric | Size | Base | Head | Change | Change % | Flagged |',
      '|---|---|---:|---:|---:|---:|---|',
    );
    for (const r of result.rows) lines.push(`| ${r.metric} | ${r.kind} | ${num(r.base)} | ${num(r.head)} | ${signed(r.delta)} | ${pct(r.percent)} | ${r.flagged ? 'yes' : ''} |`);
  }
  const all = [...(head?.problems ?? []), ...notes];
  if (all.length) lines.push('', 'Notes:', ...all.map((n) => `- ${n}`));
  return `${lines.join('\n')}\n`;
}

const base7 = (sha) => (typeof sha === 'string' && sha ? `\`${sha.slice(0, 7)}\`` : '(unknown commit)');

function publish(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

// ---- CLI -------------------------------------------------------------------

function flags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? true : argv[(i += 1)];
  }
  return out;
}

function readReport(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return 'unreadable'; // not a report: compare() says so
  }
}

function writeJson(path, value) {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Builds one checkout into `out` (client with manifest, Worker dry run) and measures it. */
function buildAndMeasure(cwd, out, commit, run) {
  const clientDir = join(out, 'client');
  const workerDir = join(out, 'worker');
  const bin = (name) => join(cwd, 'node_modules', '.bin', name);
  // --manifest and --outDir on the command line: no config change, so the same
  // command measures a base commit that predates this script.
  run(bin('vite'), ['build', '--manifest', '--outDir', clientDir, '--logLevel', 'warn'], cwd);
  const notes = [];
  let worker;
  try {
    run(bin('wrangler'), ['deploy', '--dry-run', '--assets', clientDir, '--outdir', workerDir], cwd);
    worker = workerDir;
  } catch (e) {
    notes.push(`Worker dry run failed for ${commit ?? 'this checkout'}: ${firstLine(e)}`);
  }
  const report = measure({ clientDir, workerDir: worker, commit });
  writeJson(join(out, 'report.json'), report);
  return { report, notes };
}

const firstLine = (e) => String(e?.message ?? e).split('\n')[0].slice(0, 200);

/**
 * The commit to compare with.
 *
 * On a pull request the checkout is GitHub's merge commit: its first parent is
 * the base branch tip the pull request was merged into for this run. The
 * event's `pull_request.base.sha` can be an older commit of the base branch,
 * and then whatever landed on the base branch in between would be counted as
 * this pull request's change. So for a pull request whose head commit has two
 * parents the first parent wins; `headCommit` is the raw commit object
 * (`git cat-file commit HEAD`), which names the parents in a shallow clone too.
 * Otherwise (a push, or no merge commit) it is `baseSha`.
 * Returns { sha, source } or { sha: null, source: null } when there is none.
 */
export function baseCommit({ event, baseSha, headCommit }) {
  const sha40 = (s) => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s) && !/^0+$/.test(s);
  if (event === 'pull_request' && typeof headCommit === 'string') {
    const header = headCommit.split('\n\n')[0].split('\n');
    const parents = header.filter((l) => l.startsWith('parent ')).map((l) => l.slice(7).trim());
    if (parents.length === 2 && parents.every(sha40)) return { sha: parents[0], source: 'the first parent of the merge commit' };
  }
  if (sha40(baseSha)) return { sha: baseSha, source: 'BASE_SHA' };
  return { sha: null, source: null };
}

function ci() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const out = resolve(root, process.env.BUILD_SIZE_OUT ?? 'test-results/build-size');
  // One budget for the whole step, so it cannot use up the job's time.
  const deadline = Date.now() + budgetMs();
  const run = (cmd, args, cwd) => {
    const left = deadline - Date.now();
    if (left <= 1000) throw new Error('the time budget for this step ran out');
    return execFileSync(cmd, args, { cwd, timeout: left, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  };
  const git = (...args) => run('git', args, root).trim();
  const notes = [];

  let headSha = null;
  try {
    headSha = git('rev-parse', 'HEAD');
  } catch {
    notes.push('could not read the head commit');
  }
  const head = buildAndMeasure(root, join(out, 'head'), headSha, run);
  notes.push(...head.notes);

  let base = null;
  let reason = null;
  let tree = null;
  try {
    let headCommit = null;
    try {
      headCommit = run('git', ['cat-file', 'commit', 'HEAD'], root);
    } catch {
      // no merge parents to read: BASE_SHA decides
    }
    const { sha: baseSha } = baseCommit({ event: process.env.EVENT_NAME, baseSha: process.env.BASE_SHA, headCommit });
    if (!baseSha) throw new Error('no base commit for this event');
    try {
      git('cat-file', '-e', `${baseSha}^{commit}`);
    } catch {
      git('fetch', '--no-tags', '--depth=1', 'origin', baseSha);
    }
    tree = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'build-size-base-'));
    git('worktree', 'add', '--detach', '--force', tree, baseSha);
    const lock = (dir) => readFileSync(join(dir, 'package-lock.json'), 'utf8');
    // Same lockfile: hard-link the installed tree. A symlink would put the
    // real (longer) module paths into the Worker bundle and change its size.
    let linked = false;
    if (lock(tree) === lock(root)) {
      try {
        run('cp', ['-al', join(root, 'node_modules'), join(tree, 'node_modules')], root);
        linked = true;
      } catch {
        rmSync(join(tree, 'node_modules'), { recursive: true, force: true });
      }
    }
    if (!linked) run('npm', ['ci', '--no-audit', '--no-fund'], tree);
    const built = buildAndMeasure(tree, join(out, 'base'), baseSha, run);
    base = built.report;
    notes.push(...built.notes);
  } catch (e) {
    reason = `the base build was not available (${firstLine(e)})`;
  } finally {
    if (tree) {
      try {
        execFileSync('git', ['worktree', 'remove', '--force', tree], { cwd: root, stdio: 'ignore', timeout: 30_000 });
      } catch {
        rmSync(tree, { recursive: true, force: true });
      }
    }
  }
  const result = compare(head.report, base);
  if (reason && result.status === 'no comparison') result.reason = reason;
  result.baseCommit = base?.commit ?? null;
  writeJson(join(out, 'comparison.json'), result);
  publish(summarize(head.report, result, notes));
}

function main(argv) {
  const [command, ...rest] = argv;
  const opt = flags(rest);
  if (command === 'measure') {
    const report = measure({ clientDir: String(opt.client), workerDir: typeof opt.worker === 'string' ? opt.worker : undefined, commit: typeof opt.commit === 'string' ? opt.commit : null });
    writeJson(String(opt.out), report);
    console.log(`build-size: wrote ${opt.out}`);
  } else if (command === 'compare') {
    const head = readReport(String(opt.head));
    const base = typeof opt.base === 'string' && existsSync(opt.base) && statSync(opt.base).isFile() ? readReport(opt.base) : null;
    const result = compare(head, base);
    result.baseCommit = base?.commit ?? null;
    if (typeof opt.out === 'string') writeJson(opt.out, result);
    publish(summarize(head, result));
  } else if (command === 'ci') {
    ci();
  } else {
    console.log('usage: build-size.mjs measure --client DIR [--worker DIR] --out FILE | compare --head FILE [--base FILE] [--out FILE] | ci');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // Advisory: an error is reported and the step still succeeds.
  try {
    main(process.argv.slice(2));
  } catch (e) {
    try {
      publish(`### Build size (advisory, never fails the job)\n\nNo report: ${firstLine(e)}.\n`);
    } catch {
      console.log(`build-size: no report: ${firstLine(e)}`);
    }
  }
  process.exitCode = 0;
}
