// Tests for scripts/ci/build-size.mjs (#497). Synthetic manifests only, plus the
// manifest shape and file sizes the repository's own build produced at c629d6e.
// Run with `node --test scripts/ci/*.test.mjs` (no npm install needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTES, SCHEMA, THRESHOLDS, analyze, compare, exceeds, measure, metrics, summarize } from './build-size.mjs';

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
