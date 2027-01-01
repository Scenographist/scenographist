// Tests for scripts/ci/build-size.mjs (#497). Synthetic manifests only, plus the
// manifest shape and file sizes the repository's own build produced at c629d6e.
// Run with `node --test scripts/ci/*.test.mjs` (no npm install needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUDGET_MS, ROUTES, budgetMs, SCHEMA, THRESHOLDS, analyze, baseCommit, compare, exceeds, measure, metrics, summarize } from './build-size.mjs';

// ---- baseline: `vite build --manifest` at c629d6e ---------------------------

const SPARK = '../node_modules/@sparkjsdev/spark/dist/spark.module.js';
const BASELINE = {
  [SPARK]: { file: 'assets/spark.module-wrs-JFzW.js', isDynamicEntry: true, imports: ['_review-stops-DxTbuHpq.js', 'index.html'] },
  '../node_modules/three/examples/jsm/libs/basis/basis_transcoder.js': { file: 'assets/basis_transcoder-o4Hde_L7.js' },
  '../node_modules/three/examples/jsm/libs/basis/basis_transcoder.wasm': { file: 'assets/basis_transcoder-VXdx5NbI.wasm' },
  '../node_modules/three/examples/jsm/libs/draco/draco_decoder.js': { file: 'assets/draco_decoder-fzg4nYZr.js' },
  '../node_modules/three/examples/jsm/libs/draco/draco_decoder.wasm': { file: 'assets/draco_decoder-C32yEggz.wasm' },
  '../node_modules/three/examples/jsm/libs/draco/draco_wasm_wrapper.js': { file: 'assets/draco_wasm_wrapper-DxJM36Ib.js' },
  '../node_modules/three/examples/jsm/libs/draco/gltf/draco_decoder.wasm': { file: 'assets/draco_decoder-Z1_iN-Ht.wasm' },
  '../node_modules/three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js': { file: 'assets/draco_wasm_wrapper-fZCQGLGb.js' },
  '_review-stops-DxTbuHpq.js': { file: 'assets/review-stops-DxTbuHpq.js', imports: ['index.html'], dynamicImports: [SPARK] },
  'index.html': { file: 'assets/index-CHSKRbSN.js', isEntry: true, dynamicImports: ['src/pages/studio.tsx', 'src/pages/review.tsx', 'src/pages/admin.tsx'], css: ['assets/index-dFB6HD5y.css'] },
  'src/pages/admin.tsx': { file: 'assets/admin-DMdSuAmw.js', isDynamicEntry: true, imports: ['index.html'] },
  'src/pages/review.tsx': { file: 'assets/review-CNMWz6UC.js', isDynamicEntry: true, imports: ['index.html', '_review-stops-DxTbuHpq.js'] },
  'src/pages/studio.tsx': { file: 'assets/studio-DHSF2T_w.js', isDynamicEntry: true, imports: ['index.html', '_review-stops-DxTbuHpq.js'] },
};
const BASELINE_SIZES = {
  'assets/spark.module-wrs-JFzW.js': { raw: 2801985, gzip: 969253 },
  'assets/basis_transcoder-o4Hde_L7.js': { raw: 57529, gzip: 15143 },
  'assets/basis_transcoder-VXdx5NbI.wasm': { raw: 527333, gzip: 247535 },
  'assets/draco_decoder-fzg4nYZr.js': { raw: 719410, gzip: 147373 },
  'assets/draco_decoder-C32yEggz.wasm': { raw: 285747, gzip: 88507 },
  'assets/draco_wasm_wrapper-DxJM36Ib.js': { raw: 58763, gzip: 11823 },
  'assets/draco_decoder-Z1_iN-Ht.wasm': { raw: 192420, gzip: 63395 },
  'assets/draco_wasm_wrapper-fZCQGLGb.js': { raw: 58456, gzip: 11667 },
  'assets/review-stops-DxTbuHpq.js': { raw: 980682, gzip: 265837 },
  'assets/index-CHSKRbSN.js': { raw: 996177, gzip: 306584 },
  'assets/index-dFB6HD5y.css': { raw: 105557, gzip: 17898 },
  'assets/admin-DMdSuAmw.js': { raw: 38592, gzip: 11253 },
  'assets/review-CNMWz6UC.js': { raw: 59442, gzip: 19126 },
  'assets/studio-DHSF2T_w.js': { raw: 904656, gzip: 331825 },
};

const clone = (v) => JSON.parse(JSON.stringify(v));

// ---- independent reference --------------------------------------------------
// Recomputes the startup/lazy split from the manifest without the production
// analysis: a Warshall reachability matrix for static imports, and a
// predecessor-scanning fixed point for the lazy set.

function reference(manifest, routes) {
  const keys = Object.keys(manifest);
  const at = new Map(keys.map((k, i) => [k, i]));
  const edge = (k, field) => (manifest[k][field] ?? []).filter((t) => at.has(t));
  const reach = keys.map((_, i) => keys.map((__, j) => i === j));
  for (const k of keys) for (const t of edge(k, 'imports')) reach[at.get(k)][at.get(t)] = true;
  for (let m = 0; m < keys.length; m += 1) {
    for (let i = 0; i < keys.length; i += 1) {
      if (!reach[i][m]) continue;
      for (let j = 0; j < keys.length; j += 1) if (reach[m][j]) reach[i][j] = true;
    }
  }
  const entries = keys.filter((k) => manifest[k].isEntry === true);
  const result = {};
  for (const name of Object.keys(routes)) {
    const roots = [...entries, ...routes[name].filter((k) => at.has(k))];
    const startup = keys.filter((k) => roots.some((r) => reach[at.get(r)][at.get(k)]));
    const elsewhere = [];
    for (const other of Object.keys(routes)) if (other !== name) for (const k of routes[other]) if (!startup.includes(k)) elsewhere.push(k);
    const lazy = [];
    let grew = true;
    while (grew) {
      grew = false;
      for (const k of keys) {
        if (lazy.includes(k) || elsewhere.includes(k) || startup.includes(k)) continue;
        const fromStartup = startup.some((s) => edge(s, 'dynamicImports').includes(k));
        const fromLazy = lazy.some((l) => edge(l, 'imports').includes(k) || edge(l, 'dynamicImports').includes(k));
        if (fromStartup || fromLazy) {
          lazy.push(k);
          grew = true;
        }
      }
    }
    const names = (list) => [...new Set(list.flatMap((k) => [manifest[k].file, ...(manifest[k].css ?? [])]))].sort();
    const startupFiles = names(startup);
    result[name] = { startup: startupFiles, lazy: names(lazy).filter((f) => !startupFiles.includes(f)) };
  }
  return result;
}

const total = (files, sizes, kind) => files.reduce((n, f) => n + (sizes[f]?.[kind] ?? 0), 0);

/** A report built in memory: the route split from analyze(), the totals summed here. */
function reportOf(manifest, sizes, worker = null) {
  const { routes, problems } = analyze(manifest, sizes);
  const all = Object.keys(sizes);
  return {
    schema: SCHEMA,
    commit: null,
    client: {
      total: { files: all.length, raw: total(all, sizes, 'raw'), gzip: total(all, sizes, 'gzip') },
      code: { files: 0, raw: total(all.filter((f) => /\.(js|css)$/.test(f)), sizes, 'raw'), gzip: total(all.filter((f) => /\.(js|css)$/.test(f)), sizes, 'gzip') },
      routes,
    },
    worker,
    problems,
  };
}

const row = (result, metric, kind) => result.rows.find((r) => r.metric === metric && r.kind === kind);

/** The rows the reference says must be flagged, as "metric/kind". */
function expectedFlags(baseManifest, baseSizes, headManifest, headSizes) {
  const out = [];
  const before = reference(baseManifest, ROUTES);
  const after = reference(headManifest, ROUTES);
  const check = (metric, kind, was, now) => {
    const delta = now - was;
    if (delta > 8192 && delta * 100 > was * 2) out.push(`${metric}/${kind}`);
  };
  for (const kind of ['raw', 'gzip']) {
    check('client: all files', kind, total(Object.keys(baseSizes), baseSizes, kind), total(Object.keys(headSizes), headSizes, kind));
    const code = (s) => Object.keys(s).filter((f) => /\.(js|css)$/.test(f));
    check('client: JS and CSS', kind, total(code(baseSizes), baseSizes, kind), total(code(headSizes), headSizes, kind));
    for (const name of Object.keys(ROUTES)) {
      check(`${name}: startup`, kind, total(before[name].startup, baseSizes, kind), total(after[name].startup, headSizes, kind));
      check(`${name}: lazy`, kind, total(before[name].lazy, baseSizes, kind), total(after[name].lazy, headSizes, kind));
    }
  }
  return out.sort();
}

const flagsOf = (result) => result.flagged.map((r) => `${r.metric}/${r.kind}`).sort();

// ---- baseline ---------------------------------------------------------------

test('baseline: the c629d6e manifest splits into the expected startup and lazy files', () => {
  const { routes, problems } = analyze(BASELINE, BASELINE_SIZES);
  assert.deepEqual(problems, []);
  const names = (b) => b.list.map((f) => f.file);
  const want = reference(BASELINE, ROUTES);
  for (const name of ['landing', 'studio', 'review']) {
    assert.equal(routes[name].resolved, true, name);
    assert.deepEqual(names(routes[name].startup), want[name].startup, `${name} startup`);
    assert.deepEqual(names(routes[name].lazy), want[name].lazy, `${name} lazy`);
  }
  // Spelled out once, so the reference itself is pinned.
  assert.deepEqual(names(routes.landing.startup), ['assets/index-CHSKRbSN.js', 'assets/index-dFB6HD5y.css']);
  assert.deepEqual(names(routes.landing.lazy), ['assets/admin-DMdSuAmw.js']);
  assert.deepEqual(names(routes.studio.startup), ['assets/index-CHSKRbSN.js', 'assets/index-dFB6HD5y.css', 'assets/review-stops-DxTbuHpq.js', 'assets/studio-DHSF2T_w.js']);
  assert.deepEqual(names(routes.studio.lazy), ['assets/admin-DMdSuAmw.js', 'assets/spark.module-wrs-JFzW.js']);
  assert.deepEqual(names(routes.review.startup), ['assets/index-CHSKRbSN.js', 'assets/index-dFB6HD5y.css', 'assets/review-CNMWz6UC.js', 'assets/review-stops-DxTbuHpq.js']);
  // Raw and gzip are separate sums.
  assert.deepEqual([routes.landing.startup.raw, routes.landing.startup.gzip], [1101734, 324482]);
  assert.deepEqual([routes.studio.startup.raw, routes.studio.startup.gzip], [2987072, 922144]);
  assert.deepEqual([routes.review.startup.raw, routes.review.startup.gzip], [2141858, 609445]);
  assert.deepEqual([routes.studio.lazy.raw, routes.studio.lazy.gzip], [2840577, 980506]);
});

test('baseline: compared with itself, every change is 0 and nothing is flagged', () => {
  const report = reportOf(BASELINE, BASELINE_SIZES, { files: 1, raw: 2868838, gzip: 652192 });
  const result = compare(report, clone(report));
  assert.equal(result.status, 'compared');
  assert.equal(result.rows.length, 18); // 9 metrics, raw and gzip
  assert.ok(result.rows.every((r) => r.delta === 0 && r.flagged === false));
  assert.deepEqual(result.flagged, []);
  assert.match(summarize(report, result), /No metric grew by more than 8 KiB and more than 2%\./);
});

test('shared files are counted once per bucket', () => {
  // index.html is imported by five chunks and review-stops by three; a CSS file is listed by two chunks.
  const manifest = clone(BASELINE);
  manifest['src/pages/studio.tsx'].css = ['assets/index-dFB6HD5y.css'];
  const { routes } = analyze(manifest, BASELINE_SIZES);
  assert.equal(routes.studio.startup.files, 4);
  assert.equal(routes.studio.startup.raw, 996177 + 105557 + 980682 + 904656);
  const files = routes.studio.startup.list.map((f) => f.file);
  assert.equal(new Set(files).size, files.length);
  // A file that is both startup and lazy counts as startup only.
  manifest[SPARK].css = ['assets/index-dFB6HD5y.css'];
  const again = analyze(manifest, BASELINE_SIZES).routes.studio;
  assert.ok(!again.lazy.list.some((f) => f.file === 'assets/index-dFB6HD5y.css'));
  assert.equal(again.lazy.raw, 38592 + 2801985);
});

test('a script loaded by address, such as a worker, counts with the chunk that loads it; other assets do not', () => {
  const manifest = clone(BASELINE), sizes = { ...clone(BASELINE_SIZES), 'assets/pdf.js': { raw: 10, gzip: 5 }, 'assets/pdf.worker.mjs': { raw: 100, gzip: 50 }, 'assets/pdf.wasm': { raw: 1000, gzip: 500 } };
  manifest['src/pages/admin.tsx'].dynamicImports = ['pdf'];
  manifest.pdf = { file: 'assets/pdf.js', isDynamicEntry: true, assets: ['assets/pdf.worker.mjs', 'assets/pdf.wasm'] };
  const before = analyze(BASELINE, BASELINE_SIZES).routes.landing, after = analyze(manifest, sizes).routes.landing;
  assert.equal(after.lazy.raw - before.lazy.raw, 110);
  assert.equal(after.startup.raw, before.startup.raw);
});

// ---- the issue's fixture ----------------------------------------------------

test('fixture: a 20,000-byte module moving from lazy to startup, total unchanged, is +20,000 of startup', () => {
  const sizes = {
    'assets/index-a.js': { raw: 400000, gzip: 120000 },
    'assets/studio-b.js': { raw: 300000, gzip: 90000 },
    'assets/review-c.js': { raw: 60000, gzip: 18000 },
    'assets/panel-d.js': { raw: 20000, gzip: 6000 },
  };
  const base = {
    'index.html': { file: 'assets/index-a.js', isEntry: true, dynamicImports: ['src/pages/studio.tsx', 'src/pages/review.tsx'] },
    'src/pages/studio.tsx': { file: 'assets/studio-b.js', isDynamicEntry: true, imports: ['index.html'], dynamicImports: ['src/panel.tsx'] },
    'src/pages/review.tsx': { file: 'assets/review-c.js', isDynamicEntry: true, imports: ['index.html'] },
    'src/panel.tsx': { file: 'assets/panel-d.js', isDynamicEntry: true, imports: ['index.html'] },
  };
  const head = clone(base);
  head['src/pages/studio.tsx'].dynamicImports = [];
  head['src/pages/studio.tsx'].imports.push('src/panel.tsx');
  delete head['src/panel.tsx'].isDynamicEntry;

  const result = compare(reportOf(head, sizes), reportOf(base, sizes));
  // What a total-only comparison sees: nothing.
  assert.equal(row(result, 'client: all files', 'raw').delta, 0);
  assert.equal(row(result, 'client: all files', 'gzip').delta, 0);
  assert.equal(row(result, 'client: JS and CSS', 'raw').delta, 0);
  // What the manifest shows.
  assert.equal(row(result, 'studio: startup', 'raw').delta, 20000);
  assert.equal(row(result, 'studio: startup', 'raw').base, 700000);
  assert.equal(row(result, 'studio: startup', 'raw').head, 720000);
  assert.equal(row(result, 'studio: lazy', 'raw').delta, -20000);
  assert.equal(row(result, 'studio: startup', 'gzip').delta, 6000);
  for (const metric of ['landing: startup', 'landing: lazy', 'review: startup', 'review: lazy']) assert.equal(row(result, metric, 'raw').delta, 0, metric);
  // 20,000 bytes is 2.86% of 700,000: above both thresholds. 6,000 gzip bytes is under 8 KiB.
  assert.deepEqual(flagsOf(result), ['studio: startup/raw']);
  assert.match(summarize(reportOf(head, sizes), result), /\| studio: startup \| raw \| 700,000 \| 720,000 \| \+20,000 \| \+2\.86% \| yes \|/);
});

// ---- mutation classes over the baseline -------------------------------------

test('mutations: each dynamic import made static is reported as startup growth with the total unchanged', () => {
  const edges = Object.entries(BASELINE).flatMap(([from, c]) => (c.dynamicImports ?? []).map((to) => [from, to]));
  assert.equal(edges.length, 4);
  const base = reportOf(BASELINE, BASELINE_SIZES);
  const before = reference(BASELINE, ROUTES);
  let reported = 0;
  for (const [from, to] of edges) {
    const head = clone(BASELINE);
    head[from].dynamicImports = head[from].dynamicImports.filter((k) => k !== to);
    head[from].imports = [...(head[from].imports ?? []), to];
    const result = compare(reportOf(head, BASELINE_SIZES), base);
    const after = reference(head, ROUTES);
    assert.equal(row(result, 'client: all files', 'raw').delta, 0, `${from} -> ${to}`);
    let grew = 0;
    for (const name of Object.keys(ROUTES)) {
      for (const kind of ['raw', 'gzip']) {
        const want = total(after[name].startup, BASELINE_SIZES, kind) - total(before[name].startup, BASELINE_SIZES, kind);
        assert.equal(row(result, `${name}: startup`, kind).delta, want, `${from} -> ${to}: ${name} ${kind}`);
        if (want > 0) grew += 1;
      }
    }
    assert.ok(grew > 0, `${from} -> ${to} moved nothing`);
    assert.deepEqual(flagsOf(result), expectedFlags(BASELINE, BASELINE_SIZES, head, BASELINE_SIZES), `${from} -> ${to}`);
    assert.ok(result.flagged.some((r) => / startup$/.test(r.metric)), `${from} -> ${to}: no startup row flagged`);
    reported += 1;
  }
  assert.equal(reported, 4);
});

test('mutations: growth of any one file is flagged exactly where it is above both thresholds', () => {
  const files = Object.keys(BASELINE_SIZES);
  assert.equal(files.length, 14);
  const base = reportOf(BASELINE, BASELINE_SIZES);
  const counts = { big: 0, underBytes: 0, underPercent: 0 };
  for (const file of files) {
    for (const [label, add] of [
      ['big', (s) => Math.ceil(s * 0.5) + 8193], // above both for every bucket made only of this file
      ['underBytes', () => 8192], // exactly 8 KiB: never above the byte threshold
      ['underPercent', () => 8193], // above 8 KiB, but at most 2% of any total that holds it
    ]) {
      const sizes = clone(BASELINE_SIZES);
      sizes[file].raw += add(sizes[file].raw);
      sizes[file].gzip += add(sizes[file].gzip);
      const result = compare(reportOf(BASELINE, sizes), base);
      const want = expectedFlags(BASELINE, BASELINE_SIZES, BASELINE, sizes);
      assert.deepEqual(flagsOf(result), want, `${label} ${file}`);
      if (label === 'underBytes') assert.deepEqual(want, [], `${label} ${file}`);
      if (label === 'big') assert.ok(want.length > 0 || !Object.values(reference(BASELINE, ROUTES)).some((r) => [...r.startup, ...r.lazy].includes(file)), file);
      if (label === 'underPercent') {
        // Only a bucket smaller than 409,650 bytes can be over 2% with +8,193.
        for (const flag of want) {
          const [metric, kind] = flag.split('/');
          assert.ok(row(result, metric, kind).base * 2 < 8193 * 100, flag);
        }
      }
      counts[label] += 1;
    }
  }
  assert.deepEqual(counts, { big: 14, underBytes: 14, underPercent: 14 });
});

// ---- thresholds -------------------------------------------------------------

test('thresholds: flagged only above both 8 KiB and 2%', () => {
  assert.deepEqual(THRESHOLDS, { bytes: 8192, ratio: 0.02 });
  const bases = [0, 1, 1000, 100000, 409600, 409650, 500000, 1000000, 2987072, 11641510];
  const classes = { both: 0, bytesOnly: 0, percentOnly: 0, neither: 0 };
  for (const base of bases) {
    const twoPercent = Math.floor(base / 50);
    for (const delta of new Set([-50000, -1, 0, 1, 4096, 8191, 8192, 8193, 9000, 20000, 200000, twoPercent - 1, twoPercent, twoPercent + 1])) {
      if (base + delta < 0) continue;
      const overBytes = delta > 8192;
      const overPercent = delta > 0 && delta * 100 > base * 2;
      const want = overBytes && overPercent;
      assert.equal(exceeds(base, base + delta), want, `base ${base} delta ${delta}`);
      classes[want ? 'both' : overBytes ? 'bytesOnly' : overPercent ? 'percentOnly' : 'neither'] += 1;
    }
  }
  assert.deepEqual(classes, { both: 32, bytesOnly: 20, percentOnly: 16, neither: 56 });
  // The boundaries, spelled out: exactly 8 KiB and exactly 2% are not flagged.
  assert.equal(exceeds(100000, 108192), false, '8.19% but exactly 8,192 bytes');
  assert.equal(exceeds(100000, 108193), true);
  assert.equal(exceeds(1000000, 1020000), false, '20,000 bytes but exactly 2%');
  assert.equal(exceeds(1000000, 1020001), true);
  assert.equal(exceeds(1000000, 1009000), false, '9,000 bytes is 0.9%');
  assert.equal(exceeds(100000, 104000), false, '4% is 4,000 bytes');
  assert.equal(exceeds(1000000, 900000), false, 'a decrease');
});

test('thresholds: raw and gzip are judged separately in a comparison', () => {
  const report = (raw, gzip) => ({ schema: SCHEMA, client: { total: { files: 1, raw, gzip }, routes: {} }, worker: { files: 1, raw, gzip } });
  const result = compare(report(1030000, 300500), report(1000000, 300000));
  assert.deepEqual(flagsOf(result), ['client: all files/raw', 'worker: dry-run bundle/raw']);
  assert.deepEqual(flagsOf(compare(report(1000000, 330000), report(1000000, 300000))), ['client: all files/gzip', 'worker: dry-run bundle/gzip']);
});

// ---- independent recomputation on generated manifests -----------------------

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('generated manifests: the split equals the independent reference (300 graphs, cycles included)', () => {
  const next = rng(497);
  const pick = (n) => Math.floor(next() * n);
  let compared = 0;
  let withLazy = 0;
  for (let g = 0; g < 300; g += 1) {
    const n = 4 + pick(9);
    const keys = ['index.html', 'src/pages/studio.tsx', 'src/pages/review.tsx', ...Array.from({ length: n - 3 }, (_, i) => `src/m${i}.ts`)];
    const manifest = {};
    const sizes = {};
    const css = [`assets/shared-${g}.css`, `assets/other-${g}.css`];
    for (const f of css) sizes[f] = { raw: 1000 + pick(50000), gzip: 300 + pick(9000) };
    keys.forEach((key, i) => {
      const file = `assets/c${g}-${i}.js`;
      sizes[file] = { raw: 1 + pick(900000), gzip: 1 + pick(300000) };
      const others = keys.filter((k) => k !== key);
      const some = (p) => others.filter(() => next() < p);
      manifest[key] = { file, imports: some(0.18), dynamicImports: some(0.15) };
      if (next() < 0.3) manifest[key].css = [css[pick(2)]];
      if (next() < 0.05) manifest[key].imports.push('src/not-in-manifest.ts');
    });
    manifest['index.html'].isEntry = true;
    if (next() < 0.1) delete manifest['src/pages/review.tsx']; // an unresolved route
    const want = reference(manifest, ROUTES);
    const { routes } = analyze(manifest, sizes);
    for (const name of Object.keys(ROUTES)) {
      for (const part of ['startup', 'lazy']) {
        assert.deepEqual(routes[name][part].list.map((f) => f.file), want[name][part], `graph ${g} ${name} ${part}`);
        assert.equal(routes[name][part].raw, total(want[name][part], sizes, 'raw'), `graph ${g} ${name} ${part} raw`);
        assert.equal(routes[name][part].gzip, total(want[name][part], sizes, 'gzip'), `graph ${g} ${name} ${part} gzip`);
        compared += 1;
      }
      if (want[name].lazy.length) withLazy += 1;
      assert.equal(routes[name].resolved, ROUTES[name].every((k) => manifest[k]), `graph ${g} ${name}`);
    }
  }
  assert.equal(compared, 1800);
  assert.ok(withLazy > 300, `only ${withLazy} routes had lazy files`);
});

// ---- no base, bad input ------------------------------------------------------

test('a missing or unreadable base is "no comparison", not an error', () => {
  const head = reportOf(BASELINE, BASELINE_SIZES);
  for (const base of [null, undefined]) {
    const result = compare(head, base);
    assert.deepEqual([result.status, result.reason, result.flagged.length], ['no comparison', 'no base report', 0]);
    assert.match(summarize(head, result), /\*\*No comparison\*\*: no base report\./);
    assert.match(summarize(head, result), /\| studio: startup \| 4 \| 2,987,072 \| 922,144 \|/);
  }
  for (const base of ['text', 7, [], {}, { schema: SCHEMA }, { schema: SCHEMA + 1, client: head.client }, { schema: SCHEMA, client: 'x' }]) {
    const result = compare(head, base);
    assert.deepEqual([result.status, result.flagged.length], ['no comparison', 0], JSON.stringify(base));
    assert.match(result.reason, /unreadable or from another schema/);
  }
  assert.equal(compare(null, head).status, 'no report');
  assert.equal(compare({}, null).status, 'no report');
});

test('a metric only one side has is shown as n/a and never flagged', () => {
  const head = reportOf(BASELINE, BASELINE_SIZES, { files: 1, raw: 5000000, gzip: 900000 });
  const base = reportOf(BASELINE, BASELINE_SIZES); // no Worker bundle
  delete base.client.routes.review;
  base.client.total.raw = 'many';
  const result = compare(head, base);
  for (const [metric, kind] of [['worker: dry-run bundle', 'raw'], ['worker: dry-run bundle', 'gzip'], ['review: startup', 'raw'], ['review: lazy', 'gzip'], ['client: all files', 'raw']]) {
    assert.deepEqual([row(result, metric, kind).delta, row(result, metric, kind).flagged], [null, false], `${metric} ${kind}`);
  }
  assert.deepEqual(result.flagged, []);
  assert.match(summarize(head, result), /\| worker: dry-run bundle \| raw \| n\/a \| 5,000,000 \| n\/a \| n\/a \|  \|/);
});

test('problems are reported, not thrown: unknown route page, file missing from the output, no entry', () => {
  const manifest = clone(BASELINE);
  delete manifest['src/pages/review.tsx'];
  const sizes = clone(BASELINE_SIZES);
  delete sizes['assets/studio-DHSF2T_w.js'];
  const { routes, problems } = analyze(manifest, sizes);
  assert.equal(routes.review.resolved, false);
  assert.equal(routes.studio.resolved, true);
  assert.deepEqual(problems, [
    'manifest names assets/studio-DHSF2T_w.js, which is not in the build output',
    'route review: src/pages/review.tsx is not in the manifest; measured without it',
  ]);
  assert.ok(analyze({}, {}).problems.includes('the manifest has no entry chunk'));
  assert.equal(analyze({}, {}).routes.studio.resolved, false);
});

// ---- on disk and through the CLI --------------------------------------------

const CLI = fileURLToPath(new URL('./build-size.mjs', import.meta.url));

/** Deterministic, poorly compressible bytes, so gzip sizes move with raw sizes. */
function bytes(length, seed) {
  const next = rng(seed);
  const out = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) out[i] = Math.floor(next() * 256);
  return out;
}

function writeBuild(dir, manifest, contents, worker) {
  for (const [file, data] of Object.entries(contents)) {
    mkdirSync(dirname(join(dir, 'client', file)), { recursive: true });
    writeFileSync(join(dir, 'client', file), data);
  }
  mkdirSync(join(dir, 'client', '.vite'), { recursive: true });
  writeFileSync(join(dir, 'client', '.vite', 'manifest.json'), JSON.stringify(manifest));
  mkdirSync(join(dir, 'worker'), { recursive: true });
  for (const [file, data] of Object.entries(worker)) writeFileSync(join(dir, 'worker', file), data);
}

function cli(args, env = {}) {
  try {
    return { status: 0, out: execFileSync(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) {
    return { status: e.status ?? -1, out: String(e.stdout ?? '') };
  }
}

test('on disk: measure and compare through the CLI, always exit 0', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'build-size-test-'));
  try {
    const manifest = (lazy) => ({
      'index.html': { file: 'assets/index.js', isEntry: true, css: ['assets/index.css'], dynamicImports: ['src/pages/studio.tsx', 'src/pages/review.tsx'] },
      'src/pages/studio.tsx': { file: 'assets/studio.js', isDynamicEntry: true, imports: lazy ? ['index.html'] : ['index.html', 'src/panel.tsx'], dynamicImports: lazy ? ['src/panel.tsx'] : [] },
      'src/pages/review.tsx': { file: 'assets/review.js', isDynamicEntry: true, imports: ['index.html'] },
      'src/panel.tsx': { file: 'assets/panel.js', imports: ['index.html'] },
    });
    const contents = {
      'index.html': '<!doctype html><title>synthetic</title>',
      'assets/index.js': bytes(400000, 1),
      'assets/index.css': Buffer.from('a{color:red}'.repeat(2000)),
      'assets/studio.js': bytes(300000, 2),
      'assets/review.js': bytes(60000, 3),
      'assets/panel.js': bytes(20000, 4),
      'fonts/synthetic.woff2': bytes(5000, 5),
    };
    const worker = { 'index.js': bytes(900000, 6), 'index.js.map': bytes(50000, 7), 'README.md': 'not part of the bundle' };
    writeBuild(join(tmp, 'base'), manifest(true), contents, worker);
    writeBuild(join(tmp, 'head'), manifest(false), contents, { ...worker, 'index.js': bytes(930000, 6) });
    for (const side of ['base', 'head']) {
      const r = cli(['measure', '--client', join(tmp, side, 'client'), '--worker', join(tmp, side, 'worker'), '--out', join(tmp, `${side}.json`), '--commit', side === 'base' ? 'a'.repeat(40) : 'b'.repeat(40)]);
      assert.equal(r.status, 0);
    }
    const base = JSON.parse(readFileSync(join(tmp, 'base.json'), 'utf8'));
    // Independent totals: every file once, the manifest itself and the source map left out.
    const raw = Object.values(contents).reduce((n, d) => n + Buffer.byteLength(d), 0);
    const gz = Object.values(contents).reduce((n, d) => n + gzipSync(d, { level: 9 }).length, 0);
    assert.deepEqual(base.client.total, { files: 7, raw, gzip: gz });
    assert.equal(base.client.code.files, 5);
    assert.deepEqual(base.worker, { files: 1, raw: 900000, gzip: gzipSync(worker['index.js'], { level: 9 }).length });
    assert.notEqual(base.client.total.raw, base.client.total.gzip);
    assert.equal(base.client.routes.studio.startup.raw, 400000 + 24000 + 300000);
    assert.equal(base.client.routes.studio.lazy.raw, 20000);
    assert.deepEqual(base.problems, []);
    assert.deepEqual(measure({ clientDir: join(tmp, 'base', 'client'), workerDir: join(tmp, 'base', 'worker'), commit: 'a'.repeat(40) }), base);

    // Flagged growth still exits 0, and the summary is appended for the job.
    const summary = join(tmp, 'summary.md');
    const flagged = cli(['compare', '--head', join(tmp, 'head.json'), '--base', join(tmp, 'base.json'), '--out', join(tmp, 'comparison.json')], { GITHUB_STEP_SUMMARY: summary });
    assert.equal(flagged.status, 0);
    const result = JSON.parse(readFileSync(join(tmp, 'comparison.json'), 'utf8'));
    assert.equal(row(result, 'studio: startup', 'raw').delta, 20000);
    assert.equal(row(result, 'client: all files', 'raw').delta, 0);
    assert.equal(row(result, 'worker: dry-run bundle', 'raw').delta, 30000);
    assert.deepEqual(flagsOf(result), ['studio: startup/gzip', 'studio: startup/raw', 'worker: dry-run bundle/gzip', 'worker: dry-run bundle/raw']);
    const text = readFileSync(summary, 'utf8');
    assert.match(text, /\*\*4 metric\(s\) grew by more than 8 KiB and more than 2%\*\*/);
    assert.match(text, /Base `aaaaaaa` against head `bbbbbbb`/);
    assert.match(text, /\| studio: startup \| raw \| 724,000 \| 744,000 \| \+20,000 \| \+2\.76% \| yes \|/);
    assert.equal(text.trim(), flagged.out.trim());

    // No base: "no comparison".
    for (const args of [['compare', '--head', join(tmp, 'head.json')], ['compare', '--head', join(tmp, 'head.json'), '--base', join(tmp, 'absent.json')], ['compare', '--head', join(tmp, 'head.json'), '--base', tmp]]) {
      const r = cli(args);
      assert.equal(r.status, 0);
      assert.match(r.out, /\*\*No comparison\*\*: no base report\./);
    }
    // Unreadable input and misuse: reported, exit 0.
    writeFileSync(join(tmp, 'junk.json'), '{ not json');
    const cases = [
      [['compare', '--head', join(tmp, 'head.json'), '--base', join(tmp, 'junk.json')], /\*\*No comparison\*\*: the base report is unreadable/],
      [['compare', '--head', join(tmp, 'junk.json'), '--base', join(tmp, 'base.json')], /No report: the head report is missing or unreadable\./],
      [['compare'], /No report: the head report is missing or unreadable\./],
      [['measure', '--client', join(tmp, 'absent'), '--out', join(tmp, 'x.json')], /No report: ENOENT/],
      [['measure'], /No report: /],
      [[], /usage: build-size\.mjs/],
      [['unknown'], /usage: build-size\.mjs/],
    ];
    for (const [args, want] of cases) {
      const r = cli(args);
      assert.equal(r.status, 0, args.join(' '));
      assert.match(r.out, want, args.join(' '));
    }
    // A summary file that cannot be written does not fail the step either.
    assert.equal(cli(['compare', '--head', join(tmp, 'head.json')], { GITHUB_STEP_SUMMARY: join(tmp, 'no-such-dir', 'summary.md') }).status, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('metrics: display order and names', () => {
  assert.deepEqual(
    metrics(reportOf(BASELINE, BASELINE_SIZES, { files: 1, raw: 1, gzip: 1 })).map(([name]) => name),
    ['client: all files', 'client: JS and CSS', 'landing: startup', 'landing: lazy', 'studio: startup', 'studio: lazy', 'review: startup', 'review: lazy', 'worker: dry-run bundle'],
  );
  assert.deepEqual(metrics(null), []);
});

// ---- ci.yml -----------------------------------------------------------------

test('ci.yml: one advisory step in validate, after the build, that cannot fail the job', () => {
  const text = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const lines = text.split('\n');
  const uses = lines.map((l, i) => [l, i]).filter(([l]) => l.includes('scripts/ci/build-size.mjs'));
  assert.equal(uses.length, 1);
  const at = uses[0][1];
  assert.equal(lines[at], '      - run: node scripts/ci/build-size.mjs ci');
  // The step's other keys, up to the next step.
  const step = [];
  for (let i = at + 1; i < lines.length && /^ {8}\S/.test(lines[i]); i += 1) step.push(lines[i].trim());
  assert.ok(step.includes('continue-on-error: true'), 'continue-on-error');
  const timeout = step.find((l) => l.startsWith('timeout-minutes:'));
  assert.ok(timeout && Number(timeout.split(':')[1]) <= 6, 'timeout-minutes');
  // It is in the validate job, after `npm run build`, and is not a job of its own.
  const jobStart = lines.findLastIndex((l, i) => i < at && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(l));
  assert.equal(lines[jobStart], '  validate:');
  const build = lines.findIndex((l, i) => i > jobStart && l === '      - run: npm run build');
  assert.ok(build > jobStart && build < at);
  assert.ok(!/^ {2}build-size:/m.test(text));
});

/** The step's keys and its env entries, read from the ci.yml text. */
function buildSizeStep(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.includes('scripts/ci/build-size.mjs'));
  const keys = {};
  const env = {};
  for (let i = at + 1; i < lines.length && /^ {8,}\S/.test(lines[i]); i += 1) {
    const m = /^( {8}| {10})([A-Za-z_-]+):\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    if (m[1].length === 8) keys[m[2]] = m[3];
    else if ('env' in keys) env[m[2]] = m[3];
  }
  const jobStart = lines.findLastIndex((l, i) => i < at && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(l));
  const jobTimeout = lines.slice(jobStart, at).find((l) => /^ {4}timeout-minutes:/.test(l));
  return { keys, env, jobTimeout: Number(jobTimeout?.split(':')[1]) };
}

/** Why the step would not compare with the right base or could use up the job's time; [] when sound. */
function stepProblems(text) {
  const { keys, env, jobTimeout } = buildSizeStep(text);
  const problems = [];
  if (env.BASE_SHA === undefined) problems.push('no BASE_SHA');
  else if (env.BASE_SHA !== '${{ github.event.pull_request.base.sha || github.event.before }}') problems.push('BASE_SHA is not the base commit');
  if (env.EVENT_NAME === undefined) problems.push('no EVENT_NAME');
  else if (env.EVENT_NAME !== '${{ github.event_name }}') problems.push('EVENT_NAME is not the event name');
  const minutes = Number(keys['timeout-minutes']);
  if (!(minutes <= 3)) problems.push('step bound above 3 minutes');
  else if (minutes * 60_000 - BUDGET_MS < 60_000) problems.push('step bound less than a minute above the script budget');
  if (jobTimeout !== 35) problems.push('validate is not bounded at 35 minutes');
  return problems;
}

test('ci.yml: the step names the base commit and the event, and leaves the job its time', () => {
  const text = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.deepEqual(stepProblems(text), []);
  // docs/ci.md: validate's slowest finished run was 24.9 min of 35. The step may
  // add 3, the script stops building after 2.
  assert.equal(BUDGET_MS, 120_000);
  assert.equal(budgetMs({}), 120_000);
  for (const bad of ['', 'soon', '-1', 'Infinity', 'NaN']) assert.equal(budgetMs({ BUILD_SIZE_BUDGET_MS: bad }), 120_000, bad);
  assert.equal(budgetMs({ BUILD_SIZE_BUDGET_MS: '0' }), 0);
  assert.equal(budgetMs({ BUILD_SIZE_BUDGET_MS: '45000' }), 45000);
  assert.ok(24.9 + Number(buildSizeStep(text).keys['timeout-minutes']) <= 35 - 4);

  // Mutations of the workflow text, each rejected for its own reason.
  const envBlock = /        env:\n          EVENT_NAME: .*\n          BASE_SHA: .*\n/;
  assert.match(text, envBlock);
  const mutations = [
    ['no BASE_SHA+no EVENT_NAME', text.replace(envBlock, '')],
    ['no BASE_SHA', text.replace(/\n          BASE_SHA: .*\n/, '\n')],
    ['BASE_SHA is not the base commit', text.replace(/(\n          BASE_SHA: ).*\n/, '$1${{ github.sha }}\n')],
    ['BASE_SHA is not the base commit', text.replace(/(\n          BASE_SHA: ).*\n/, '$1${{ github.event.pull_request.head.sha }}\n')],
    ['no EVENT_NAME', text.replace(/\n          EVENT_NAME: .*\n/, '\n')],
    ['EVENT_NAME is not the event name', text.replace(/(\n          EVENT_NAME: ).*\n/, '$1push\n')],
    ['step bound above 3 minutes', text.replace(/(build-size\.mjs ci\n(?:.*\n)?        timeout-minutes: )\d+/, '$16')],
    ['step bound above 3 minutes', text.replace(/(build-size\.mjs ci\n(?:.*\n)?)        timeout-minutes: \d+\n/, '$1')],
    ['step bound less than a minute above the script budget', text.replace(/(build-size\.mjs ci\n(?:.*\n)?        timeout-minutes: )\d+/, '$12')],
  ];
  for (const [reason, mutated] of mutations) {
    assert.notEqual(mutated, text, reason);
    assert.deepEqual(stepProblems(mutated), reason.split('+'));
  }
  assert.equal(mutations.length, 9);
});

// ---- the base commit ---------------------------------------------------------

const sha = (c) => c.repeat(40);
const commitText = (parents, message = 'synthetic') => `tree ${sha('e')}\n${parents.map((p) => `parent ${p}\n`).join('')}author t <t@example.invalid> 0 +0000\ncommitter t <t@example.invalid> 0 +0000\n\n${message}\n`;

test('base commit: a pull request compares with the first parent of its merge commit, a push with BASE_SHA', () => {
  const merge = commitText([sha('a'), sha('b')]);
  const first = { sha: sha('a'), source: 'the first parent of the merge commit' };
  const given = { sha: sha('c'), source: 'BASE_SHA' };
  const none = { sha: null, source: null };
  const cases = [
    // A stale pull_request.base.sha does not win over the merge commit's first parent.
    [{ event: 'pull_request', baseSha: sha('c'), headCommit: merge }, first],
    [{ event: 'pull_request', baseSha: undefined, headCommit: merge }, first],
    // A signed merge commit: the header continues after the parents.
    [{ event: 'pull_request', baseSha: sha('c'), headCommit: merge.replace('\n\n', '\ngpgsig -----BEGIN-----\n abc\n -----END-----\n\n') }, first],
    // Not a pull request: the merge commit's parents are not consulted.
    [{ event: 'push', baseSha: sha('c'), headCommit: merge }, given],
    [{ event: undefined, baseSha: sha('c'), headCommit: merge }, given],
    // A pull request whose head is not a two-parent merge: BASE_SHA.
    [{ event: 'pull_request', baseSha: sha('c'), headCommit: commitText([sha('a')]) }, given],
    [{ event: 'pull_request', baseSha: sha('c'), headCommit: commitText([sha('a'), sha('b'), sha('d')]) }, given],
    [{ event: 'pull_request', baseSha: sha('c'), headCommit: null }, given],
    // "parent" lines in the message are not parents.
    [{ event: 'pull_request', baseSha: sha('c'), headCommit: commitText([sha('a')], `x\nparent ${sha('b')}`) }, given],
    // No usable commit: all zeros (a new branch), empty, short, not hex.
    [{ event: 'push', baseSha: sha('0'), headCommit: merge }, none],
    [{ event: 'push', baseSha: '', headCommit: merge }, none],
    [{ event: 'push', baseSha: undefined, headCommit: merge }, none],
    [{ event: 'push', baseSha: 'abc1234', headCommit: merge }, none],
    [{ event: 'push', baseSha: `${sha('a')} --upload-pack=x`, headCommit: merge }, none],
    [{ event: 'pull_request', baseSha: '', headCommit: commitText([sha('0'), sha('b')]) }, none],
  ];
  for (const [input, want] of cases) assert.deepEqual(baseCommit(input), want, JSON.stringify(input).slice(0, 120));
  assert.equal(cases.length, 15);
});

// ---- the `ci` subcommand, end to end ------------------------------------------
// A synthetic git repository with stand-ins for vite, wrangler and npm, so the
// real `ci` code runs: both builds, the base worktree, the node_modules link
// and the head/base comparison. No network, no installed packages.

/** Deterministic, poorly compressible bytes; also embedded in the stand-ins. */
function stubBytes(length, seed) {
  const out = Buffer.alloc(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i += 1) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

const STUB_HEAD = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
${stubBytes.toString()}
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const read = (name) => JSON.parse(fs.readFileSync(path.join(process.cwd(), name), 'utf8'));
const log = (tool) => process.env.STUB_LOG && fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool, cwd: fs.realpathSync(process.cwd()), args, self: fs.realpathSync(process.argv[1]), nlink: fs.statSync(process.argv[1]).nlink }) + '\\n');
`;
// vite: builds what site.json and sizes.json of the checkout describe; the
// manifest is written only when --manifest was asked for.
const STUB_VITE = `${STUB_HEAD}log('vite');
if (args[0] !== 'build' || !flag('--outDir')) { console.error('stub vite: unexpected arguments'); process.exit(2); }
const out = flag('--outDir');
const site = read('site.json');
const sizes = read('sizes.json');
for (const [file, seed] of Object.entries(site.files)) {
  fs.mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
  fs.writeFileSync(path.join(out, file), stubBytes(sizes[file], seed));
}
if (args.includes('--manifest')) {
  fs.mkdirSync(path.join(out, '.vite'), { recursive: true });
  fs.writeFileSync(path.join(out, '.vite', 'manifest.json'), JSON.stringify(site.manifest));
}
`;
const STUB_WRANGLER = `${STUB_HEAD}log('wrangler');
if (process.env.STUB_WRANGLER_FAIL) { console.error('stub wrangler: refused'); process.exit(1); }
if (args[0] !== 'deploy' || !args.includes('--dry-run') || !flag('--assets') || !flag('--outdir')) { console.error('stub wrangler: unexpected arguments'); process.exit(2); }
const out = flag('--outdir');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'index.js'), stubBytes(read('sizes.json').worker, 99));
fs.writeFileSync(path.join(out, 'index.js.map'), stubBytes(70000, 98));
fs.writeFileSync(path.join(out, 'README.md'), 'synthetic');
`;
// npm: `npm ci` copies the stand-ins into the checkout it runs in.
const STUB_NPM = `${STUB_HEAD}log('npm');
if (args[0] !== 'ci') process.exit(2);
fs.mkdirSync(path.join(process.cwd(), 'node_modules', '.bin'), { recursive: true });
for (const name of ['vite', 'wrangler']) fs.copyFileSync(path.join(__dirname, '..', 'stubs', name), path.join(process.cwd(), 'node_modules', '.bin', name), fs.constants.COPYFILE_FICLONE);
for (const name of ['vite', 'wrangler']) fs.chmodSync(path.join(process.cwd(), 'node_modules', '.bin', name), 0o755);
`;

const SITE_FILES = { 'index.html': 1, 'assets/index.js': 2, 'assets/index.css': 3, 'assets/studio.js': 4, 'assets/review.js': 5, 'assets/panel.js': 6 };
const siteOf = (panelLazy) => ({
  files: SITE_FILES,
  manifest: {
    'index.html': { file: 'assets/index.js', isEntry: true, css: ['assets/index.css'], dynamicImports: ['src/pages/studio.tsx', 'src/pages/review.tsx'] },
    'src/pages/studio.tsx': { file: 'assets/studio.js', isDynamicEntry: true, imports: panelLazy ? ['index.html'] : ['index.html', 'src/panel.tsx'], dynamicImports: panelLazy ? ['src/panel.tsx'] : [] },
    'src/pages/review.tsx': { file: 'assets/review.js', isDynamicEntry: true, imports: ['index.html'] },
    'src/panel.tsx': { file: 'assets/panel.js', imports: ['index.html'] },
  },
});
const sizesOfSite = (index) => ({ 'index.html': 300, 'assets/index.js': index, 'assets/index.css': 9000, 'assets/studio.js': 100000, 'assets/review.js': 50000, 'assets/panel.js': 20000, worker: 500000 });
const PANEL_GZIP = gzipSync(stubBytes(20000, SITE_FILES['assets/panel.js']), { level: 9 }).length;
const indexGzip = (length) => gzipSync(stubBytes(length, SITE_FILES['assets/index.js']), { level: 9 }).length;

/**
 * The repository:  A (panel lazy) -- B (index.js +50,000, "landed on main")
 *                    \                \
 *                     F (panel moved to startup) -- M (merge of F into B, like a pull request's merge ref)
 * and L on top of B with another package-lock.json.
 */
function makeRepo(tmp) {
  const repo = join(tmp, 'repo');
  mkdirSync(repo);
  const env = { PATH: process.env.PATH, HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (name, value) => writeFileSync(join(repo, name), `${JSON.stringify(value, null, 1)}\n`);
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, '.gitignore'), 'node_modules\nscripts\ntest-results\n');
  write('package-lock.json', { lockfileVersion: 3, synthetic: 1 });
  write('site.json', siteOf(true));
  write('sizes.json', sizesOfSite(300000));
  const A = commit('A');
  git('checkout', '-q', '-b', 'feature');
  write('site.json', siteOf(false));
  const F = commit('F');
  git('checkout', '-q', 'main');
  write('sizes.json', sizesOfSite(350000));
  const B = commit('B');
  git('checkout', '-q', '-b', 'merge');
  git('merge', '-q', '--no-ff', '-m', 'M', 'feature');
  const M = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'lock', 'main');
  write('package-lock.json', { lockfileVersion: 3, synthetic: 2 });
  const L = commit('L');
  // The stand-ins: untracked, as node_modules and the head's script are on CI.
  mkdirSync(join(tmp, 'stubs'));
  mkdirSync(join(tmp, 'bin'));
  for (const [dir, name, text] of [['stubs', 'vite', STUB_VITE], ['stubs', 'wrangler', STUB_WRANGLER], ['bin', 'npm', STUB_NPM]]) {
    writeFileSync(join(tmp, dir, name), text);
    chmodSync(join(tmp, dir, name), 0o755);
  }
  const install = (dir) => {
    mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
    for (const name of ['vite', 'wrangler']) {
      copyFileSync(join(tmp, 'stubs', name), join(dir, 'node_modules', '.bin', name));
      chmodSync(join(dir, 'node_modules', '.bin', name), 0o755);
    }
    mkdirSync(join(dir, 'scripts', 'ci'), { recursive: true });
    copyFileSync(CLI, join(dir, 'scripts', 'ci', 'build-size.mjs'));
  };
  install(repo);
  return { repo, git, env, install, commits: { A, B, F, M, L } };
}

/** Runs `build-size.mjs ci` in a checkout; returns the status, the summary and what the stand-ins were asked. */
function runCi(tmp, dir, name, extra = {}) {
  const out = join(tmp, `out-${name}`);
  const log = join(tmp, `log-${name}.jsonl`);
  const summary = join(tmp, `summary-${name}.md`);
  const env = { PATH: `${join(tmp, 'bin')}:${process.env.PATH}`, HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', RUNNER_TEMP: tmp, BUILD_SIZE_OUT: out, STUB_LOG: log, GITHUB_STEP_SUMMARY: summary, ...extra };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  let status = 0;
  let stdout = '';
  try {
    stdout = execFileSync(process.execPath, [join(dir, 'scripts', 'ci', 'build-size.mjs'), 'ci'], { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    status = e.status ?? -1;
    stdout = String(e.stdout ?? '');
  }
  const json = (file) => (existsSync(join(env.BUILD_SIZE_OUT ?? out, file)) ? JSON.parse(readFileSync(join(env.BUILD_SIZE_OUT ?? out, file), 'utf8')) : null);
  return {
    status,
    stdout,
    summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '',
    calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [],
    comparison: json('comparison.json'),
    head: json('head/report.json'),
    base: json('base/report.json'),
  };
}

const deltas = (comparison) => Object.fromEntries(comparison.rows.filter((r) => r.delta !== 0).map((r) => [`${r.metric}/${r.kind}`, r.delta]));
const leftovers = (tmp) => readdirSync(tmp).filter((n) => n.startsWith('build-size-base-'));

test('ci subcommand: builds head and base, compares head against base, in a synthetic repository', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'build-size-ci-'));
  try {
    const { repo, git, env: gitEnv, install, commits } = makeRepo(tmp);
    const real = (p) => execFileSync('realpath', [p], { encoding: 'utf8' }).trim();
    const moved = { 'studio: startup/raw': 20000, 'studio: startup/gzip': PANEL_GZIP, 'studio: lazy/raw': -20000, 'studio: lazy/gzip': -PANEL_GZIP };
    const indexGrowth = indexGzip(350000) - indexGzip(300000);
    assert.ok(PANEL_GZIP > THRESHOLDS.bytes && indexGrowth > THRESHOLDS.bytes);

    // 1. A pull request: HEAD is the merge commit M of F into B, and the
    //    event's base commit is the older A. The base is B, so only the
    //    pull request's own change is reported: the 20,000-byte move.
    git('checkout', '-q', '--detach', commits.M);
    let r = runCi(tmp, repo, 'pr', { EVENT_NAME: 'pull_request', BASE_SHA: commits.A });
    assert.equal(r.status, 0);
    assert.equal(r.comparison.status, 'compared');
    assert.equal(r.comparison.baseCommit, commits.B);
    assert.equal(r.head.commit, commits.M);
    assert.equal(r.base.commit, commits.B);
    assert.deepEqual(deltas(r.comparison), moved);
    assert.deepEqual(flagsOf(r.comparison), ['studio: startup/gzip', 'studio: startup/raw']);
    assert.equal(row(r.comparison, 'studio: startup', 'raw').base, 350000 + 9000 + 100000);
    assert.equal(row(r.comparison, 'studio: startup', 'raw').head, 350000 + 9000 + 100000 + 20000);
    assert.equal(row(r.comparison, 'client: all files', 'raw').head, 300 + 350000 + 9000 + 100000 + 50000 + 20000);
    // The Worker row is the dry-run bundle without its source map and README.
    assert.deepEqual([row(r.comparison, 'worker: dry-run bundle', 'raw').base, row(r.comparison, 'worker: dry-run bundle', 'raw').head], [500000, 500000]);
    assert.match(r.summary, /\*\*2 metric\(s\) grew by more than 8 KiB and more than 2%\*\*/);
    assert.ok(r.summary.includes(`Base \`${commits.B.slice(0, 7)}\` against head \`${commits.M.slice(0, 7)}\``));
    assert.ok(r.summary.includes('| studio: startup | raw | 459,000 | 479,000 | +20,000 | +4.36% | yes |'));
    assert.equal(r.stdout.trim(), r.summary.trim());
    // Both sides were built the same way: vite with the manifest, then the
    // Worker dry run on that client build; head in the checkout, base in a
    // temporary worktree whose node_modules are hard links, not an install.
    assert.deepEqual(r.calls.map((c) => c.tool), ['vite', 'wrangler', 'vite', 'wrangler']);
    for (const c of r.calls.filter((c) => c.tool === 'vite')) assert.deepEqual(c.args.slice(0, 3), ['build', '--manifest', '--outDir']);
    for (const c of r.calls.filter((c) => c.tool === 'wrangler')) assert.deepEqual(c.args.slice(0, 3), ['deploy', '--dry-run', '--assets']);
    assert.equal(r.calls[0].cwd, real(repo));
    assert.equal(r.calls[1].cwd, real(repo));
    assert.notEqual(r.calls[2].cwd, real(repo));
    assert.match(r.calls[2].cwd, /build-size-base-/);
    assert.equal(r.calls[3].cwd, r.calls[2].cwd);
    assert.ok(r.calls[2].self.startsWith(`${r.calls[2].cwd}/node_modules/.bin/`), 'the base runs its own copy of the tool path, not a symlink into the head');
    assert.equal(r.calls[0].nlink, 1);
    assert.ok(r.calls[2].nlink >= 2, 'hard-linked');
    // The worktree is gone afterwards.
    assert.deepEqual(leftovers(tmp), []);
    assert.equal(git('worktree', 'list').split('\n').length, 1);
    assert.equal(git('rev-parse', 'HEAD'), commits.M);

    // 2. The same checkout as a push with BASE_SHA = A: what landed on main
    //    (index.js +50,000) is in the comparison. This is what the stale
    //    pull-request base would have attributed to the pull request.
    r = runCi(tmp, repo, 'push', { EVENT_NAME: 'push', BASE_SHA: commits.A });
    assert.equal(r.status, 0);
    assert.equal(r.comparison.baseCommit, commits.A);
    assert.deepEqual(deltas(r.comparison), {
      'client: all files/raw': 50000, 'client: all files/gzip': indexGrowth,
      'client: JS and CSS/raw': 50000, 'client: JS and CSS/gzip': indexGrowth,
      'landing: startup/raw': 50000, 'landing: startup/gzip': indexGrowth,
      'studio: startup/raw': 70000, 'studio: startup/gzip': indexGrowth + PANEL_GZIP,
      'studio: lazy/raw': -20000, 'studio: lazy/gzip': -PANEL_GZIP,
      'review: startup/raw': 50000, 'review: startup/gzip': indexGrowth,
    });
    assert.equal(r.comparison.flagged.length, 10);

    // 3. Head compared with itself changes nothing (why BASE_SHA must not be the head).
    r = runCi(tmp, repo, 'self', { EVENT_NAME: 'push', BASE_SHA: commits.M });
    assert.equal(r.comparison.status, 'compared');
    assert.deepEqual(deltas(r.comparison), {});

    // 4. No base commit: no comparison, this build's sizes, exit 0. Without
    //    BUILD_SIZE_OUT the files go to test-results/build-size in the checkout.
    const noBase = [undefined, '', '0'.repeat(40), 'main', commits.A.slice(0, 12)];
    for (const [i, BASE_SHA] of noBase.entries()) {
      r = runCi(tmp, repo, `none-${i}`, { EVENT_NAME: 'push', BASE_SHA, BUILD_SIZE_OUT: i === 0 ? undefined : join(tmp, `out-none-${i}`) });
      assert.equal(r.status, 0);
      assert.match(r.summary, /\*\*No comparison\*\*: the base build was not available \(no base commit for this event\)\./);
      assert.ok(r.summary.includes('| studio: startup | 4 | 479,000 |'));
      assert.deepEqual(r.calls.map((c) => c.tool), ['vite', 'wrangler']);
    }
    assert.equal(JSON.parse(readFileSync(join(repo, 'test-results', 'build-size', 'comparison.json'), 'utf8')).status, 'no comparison');
    assert.equal(git('status', '--porcelain'), '', 'the default output directory is ignored');
    // A base commit the repository does not have and cannot fetch.
    r = runCi(tmp, repo, 'absent', { EVENT_NAME: 'push', BASE_SHA: 'd'.repeat(40) });
    assert.equal(r.status, 0);
    assert.match(r.summary, /\*\*No comparison\*\*: the base build was not available \(/);
    assert.deepEqual(leftovers(tmp), []);

    // 5. Another package-lock.json on the base: `npm ci` runs in the base
    //    worktree instead of the hard link, and the comparison is still made.
    git('checkout', '-q', '--detach', commits.L);
    r = runCi(tmp, repo, 'lock', { EVENT_NAME: 'push', BASE_SHA: commits.B });
    assert.equal(r.status, 0);
    assert.equal(r.comparison.status, 'compared');
    assert.deepEqual(deltas(r.comparison), {});
    assert.deepEqual(r.calls.map((c) => c.tool), ['vite', 'wrangler', 'npm', 'vite', 'wrangler']);
    assert.deepEqual(r.calls[2].args.slice(0, 1), ['ci']);
    assert.equal(r.calls[2].cwd, r.calls[3].cwd);
    assert.match(r.calls[2].cwd, /build-size-base-/);
    assert.equal(r.calls[3].nlink, 1, 'installed, not linked');
    assert.deepEqual(leftovers(tmp), []);

    // 6. The Worker dry run fails on both sides: said in the notes, the client
    //    rows are still compared, and the Worker row is absent.
    git('checkout', '-q', '--detach', commits.M);
    r = runCi(tmp, repo, 'worker', { EVENT_NAME: 'pull_request', BASE_SHA: commits.A, STUB_WRANGLER_FAIL: '1' });
    assert.equal(r.status, 0);
    assert.deepEqual(deltas(r.comparison), moved);
    assert.equal(r.head.worker, null);
    assert.equal(row(r.comparison, 'worker: dry-run bundle', 'raw'), undefined);
    assert.ok(r.summary.includes(`- Worker dry run failed for ${commits.M}: `));
    assert.ok(r.summary.includes(`- Worker dry run failed for ${commits.B}: `));

    // 7. The time budget is used up: nothing is built, "No report", exit 0.
    r = runCi(tmp, repo, 'budget', { EVENT_NAME: 'pull_request', BASE_SHA: commits.A, BUILD_SIZE_BUDGET_MS: '0' });
    assert.equal(r.status, 0);
    assert.match(r.summary, /No report: the time budget for this step ran out\./);
    assert.deepEqual(r.calls, []);

    // 8. A shallow clone of the merge commit, as actions/checkout makes it:
    //    the first parent is read from the commit object and fetched.
    const shallow = join(tmp, 'shallow');
    execFileSync('git', ['clone', '-q', '--depth=1', '--branch', 'merge', `file://${repo}`, shallow], { env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    install(shallow);
    writeFileSync(join(shallow, '.git', 'info', 'exclude'), 'node_modules\nscripts\n');
    const inShallow = (...args) => execFileSync('git', args, { cwd: shallow, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    assert.equal(inShallow('rev-list', '--count', 'HEAD'), '1');
    assert.throws(() => inShallow('cat-file', '-e', `${commits.B}^{commit}`));
    r = runCi(tmp, shallow, 'shallow', { EVENT_NAME: 'pull_request', BASE_SHA: commits.A });
    assert.equal(r.status, 0);
    assert.equal(r.comparison.status, 'compared');
    assert.equal(r.comparison.baseCommit, commits.B);
    assert.deepEqual(deltas(r.comparison), moved);
    assert.deepEqual(leftovers(tmp), []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---- what is measured on disk -------------------------------------------------

test('on disk: gzip is level 9 per file, and .js, .mjs and .css are the code files', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'build-size-gzip-'));
  try {
    // Text-like bytes, for which gzip level 9 and the default level differ.
    const next = rng(7);
    const words = Array.from({ length: 400 }, () => Array.from({ length: 3 + Math.floor(next() * 9) }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join(''));
    const text = (n) => Buffer.from(Array.from({ length: n }, () => words[Math.floor(next() * next() * words.length)]).join(' '));
    const contents = {
      'index.html': text(40),
      'assets/index.js': text(60000),
      'assets/worker-helper.mjs': text(30000),
      'assets/index.css': text(8000),
      'assets/index.js.map': text(5000),
      'assets/data.json': text(5000),
      'assets/font.woff2': text(5000),
      'assets/notjs': text(5000),
      'assets/x.cjs': text(5000),
    };
    const manifest = { 'index.html': { file: 'assets/index.js', isEntry: true, css: ['assets/index.css'] } };
    writeBuild(tmp, manifest, contents, { 'index.js': text(20000), 'index.js.map': text(9000), 'README.md': 'synthetic' });
    const at = (level) => (names) => names.reduce((n, f) => n + gzipSync(contents[f], level === null ? {} : { level }).length, 0);
    const all = Object.keys(contents);
    const code = ['assets/index.js', 'assets/worker-helper.mjs', 'assets/index.css'];
    // The fixture tells the levels apart, for every file set asserted below.
    for (const names of [all, code, ['assets/index.js', 'assets/index.css']]) {
      assert.notEqual(at(9)(names), at(null)(names));
      assert.notEqual(at(9)(names), at(1)(names));
    }
    const report = measure({ clientDir: join(tmp, 'client'), workerDir: join(tmp, 'worker'), routes: { landing: [] } });
    const raw = (names) => names.reduce((n, f) => n + contents[f].length, 0);
    assert.deepEqual(report.client.total, { files: all.length, raw: raw(all), gzip: at(9)(all) });
    assert.deepEqual(report.client.code, { files: 3, raw: raw(code), gzip: at(9)(code) });
    const startup = report.client.routes.landing.startup;
    assert.equal(report.worker.files, 1);
    assert.equal(report.worker.raw, readFileSync(join(tmp, 'worker', 'index.js')).length);
    assert.equal(report.worker.gzip, gzipSync(readFileSync(join(tmp, 'worker', 'index.js')), { level: 9 }).length);
    assert.notEqual(report.worker.gzip, gzipSync(readFileSync(join(tmp, 'worker', 'index.js'))).length);
    assert.deepEqual([startup.files, startup.raw, startup.gzip], [2, raw(['assets/index.js', 'assets/index.css']), at(9)(['assets/index.js', 'assets/index.css'])]);
    assert.deepEqual(report.problems, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
