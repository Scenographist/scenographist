#!/usr/bin/env node
// Coverage intelligence (SCENO-INT-26, #606).
//
// Runs each given `node --test` file alone under Node's built-in coverage
// (`--experimental-test-coverage --test-reporter=lcov`), and records:
//
//   - per source file: line and function denominators and hits;
//   - per test file: the functions ("symbols") it executed, so each symbol
//     can be traced to the test files that reached it;
//   - exclusions with a reason: test files themselves, files outside the
//     repository, dependencies;
//   - the exit code of each test file, kept apart from coverage.
//
// Coverage says which code ran, not that it is correct. Every document has
// claim "execution-only"; there is no field for correctness, and the closed
// validator refuses one. A passing test that executes a function does not
// make the function verified: mutation.mjs asks the next question (would the
// tests notice if it changed?), and its survivors are the answer.
//
// No npm dependency is used. The Vitest suites are out of scope: no Vitest
// coverage provider is installed, and adding one is an owner decision.
// Symbols are `<file>#<function>:<line>` from LCOV FN records; SCENO-INT-23
// (#640) will provide graph symbol IDs to reconcile with. SCENO-INT-03 (#583)
// owns the closed schemas; validateCoverage() is provisional.
//
// Usage:
//   node scripts/intelligence/coverage.mjs <out.json> --sha <40-hex> <test-file>... [--root <dir>]
// Exit: 0 written, every test file passed; 1 written, a test file failed or
// coverage was incomplete; 2 nothing written.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SCHEMA = 'sceno.intelligence.coverage/v1';
export const CLAIM = 'execution-only';
export const EXCLUSION_REASONS = ['test-file', 'outside-repository', 'dependency'];

const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const FILE = /^(?!.*\/\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_][A-Za-z0-9_./-]{0,254}\.(?:mjs|cjs|js|ts|mts)$/;
const TEST_FILE = /\.test\.(?:mjs|cjs|js|ts|mts)$/;
const NAME = /^[A-Za-z0-9_$]{1,200}$/;
const SYMBOL = /^(?!.*\/\/)[A-Za-z0-9_][A-Za-z0-9_./-]{0,254}#[A-Za-z0-9_$]{1,200}:\d{1,7}$/;
const MAX_LCOV_BYTES = 64 * 1024 * 1024;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const keysAre = (v, keys) => plain(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const count = (v) => Number.isSafeInteger(v) && v >= 0;
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (plain(value))
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
const digestOf = (doc) => {
  const { digest: _d, ...rest } = doc;
  return sha256(canonical(rest));
};

/** The repository-relative POSIX path of an LCOV SF entry, or an exclusion reason. */
export function classifyPath(sf, root) {
  const rel = isAbsolute(sf) ? relative(root, sf) : sf;
  const posix = rel.split(sep).join('/');
  if (!posix || posix.startsWith('../') || posix === '..' || isAbsolute(rel)) return { reason: 'outside-repository' };
  if (posix.split('/').includes('node_modules')) return { reason: 'dependency', file: posix };
  if (!FILE.test(posix)) return { reason: 'outside-repository' };
  if (TEST_FILE.test(posix)) return { reason: 'test-file', file: posix };
  return { file: posix };
}

/**
 * Parses LCOV text into per-file records. Each record's denominators are
 * recomputed from its DA / FN / FNDA / BRDA lines and compared with the
 * LF/LH/FNF/FNH/BRF/BRH summary; a disagreement is a problem, not silently
 * trusted.
 */
export function parseLcov(text, root) {
  if (typeof text !== 'string' || text.length > MAX_LCOV_BYTES) throw new Error('lcov input is not text or is too large');
  const files = new Map();
  const exclusions = new Map();
  const problems = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line === 'TN:' || line.startsWith('TN:')) continue;
    if (line.startsWith('SF:')) {
      const where = classifyPath(line.slice(3), root);
      if (where.reason) {
        if (where.file) exclusions.set(where.file, where.reason);
        else exclusions.set(`#outside-${exclusions.size}`, where.reason);
        current = { skip: true };
      } else current = { file: where.file, da: new Map(), fn: new Map(), fnda: new Map(), ambiguous: new Set(), br: [], summary: {} };
      continue;
    }
    if (!current) {
      problems.push('record-outside-file');
      continue;
    }
    if (line === 'end_of_record') {
      if (!current.skip) {
        if (files.has(current.file)) problems.push('duplicate-file');
        files.set(current.file, finish(current, problems));
      }
      current = null;
      continue;
    }
    if (current.skip) continue;
    const [tag, rest = ''] = [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1)];
    const parts = rest.split(',');
    if (tag === 'DA') current.da.set(Number(parts[0]), Number(parts[1]));
    else if (tag === 'FN' || tag === 'FNDA') {
      const name = parts.slice(1).join(',');
      const map = tag === 'FN' ? current.fn : current.fnda;
      if (map.has(name)) current.ambiguous.add(name);
      map.set(name, Number(parts[0]));
    }
    else if (tag === 'BRDA') current.br.push(parts[3] === '-' ? 0 : Number(parts[3]));
    else if (['LF', 'LH', 'FNF', 'FNH', 'BRF', 'BRH'].includes(tag)) current.summary[tag] = Number(rest);
    else problems.push('unknown-record');
  }
  if (current) problems.push('unterminated-record');
  return {
    files: [...files.values()].sort((a, b) => (a.file < b.file ? -1 : 1)),
    exclusions: [...exclusions.entries()].filter(([f]) => !f.startsWith('#')).map(([file, reason]) => ({ file, reason })).sort((a, b) => (a.file < b.file ? -1 : 1)),
    outside: [...exclusions.keys()].filter((f) => f.startsWith('#')).length,
    problems: [...new Set(problems)].sort(),
  };
}

function finish(r, problems) {
  const valid = (n) => Number.isSafeInteger(n) && n >= 0;
  if (![...r.da.keys()].every((k) => Number.isSafeInteger(k) && k > 0) || ![...r.da.values()].every(valid)) problems.push('invalid-line');
  const lines = { found: r.da.size, hit: [...r.da.values()].filter((h) => h > 0).length };
  if (r.ambiguous.size) problems.push('ambiguous-function');
  const raw = [...r.fn.entries()]
    .filter(([name]) => !r.ambiguous.has(name))
    .filter(([name, line]) => NAME.test(name) && Number.isSafeInteger(line) && line > 0)
    .map(([name, line]) => ({ name, line, hits: valid(r.fnda.get(name)) ? r.fnda.get(name) : 0 }));
  if (raw.length !== r.fn.size - [...r.ambiguous].filter((name) => r.fn.has(name)).length) problems.push('invalid-function');
  const branches = { found: r.br.length, hit: r.br.filter((h) => h > 0).length };
  const s = r.summary;
  if ((s.LF !== undefined && s.LF !== lines.found) || (s.LH !== undefined && s.LH !== lines.hit)) problems.push('line-summary-mismatch');
  if ((s.FNF !== undefined && s.FNF !== raw.length) || (s.FNH !== undefined && s.FNH !== raw.filter((f) => f.hits > 0).length)) problems.push('function-summary-mismatch');
  // Node numbers anonymous functions in the order V8 found them, which varies
  // between runs: they become "anonymous" at their line, and anonymous
  // functions on one line are one symbol (executed if any of them ran).
  const merged = new Map();
  for (const f of raw) {
    const name = /^anonymous_\d+$/.test(f.name) ? 'anonymous' : f.name;
    const key = `${name}:${f.line}`;
    const prev = merged.get(key);
    merged.set(key, { name, line: f.line, hits: Math.max(prev?.hits ?? 0, f.hits) });
  }
  const functions = [...merged.values()].sort((a, b) => a.line - b.line || (a.name < b.name ? -1 : 1));
  if ((s.BRF !== undefined && s.BRF !== branches.found) || (s.BRH !== undefined && s.BRH !== branches.hit)) problems.push('branch-summary-mismatch');
  return { file: r.file, lines, functions, branches };
}

const symbolOf = (file, f) => `${file}#${f.name}:${f.line}`;

/** Runs one test file alone under coverage. */
export function runCovered(testFile, root, { timeoutMs = 300_000, environment = process.env } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-'));
  try {
    const out = join(dir, 'lcov.info');
    const r = spawnSync(process.execPath, ['--test', '--experimental-test-coverage', '--test-reporter=lcov', `--test-reporter-destination=${out}`, testFile], {
      cwd: root,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      // An inherited NODE_V8_COVERAGE (even empty) makes the child fail, and an inherited
      // NODE_TEST_CONTEXT (set when this runs under node --test) changes its reporter; both are removed.
      env: Object.fromEntries(Object.entries(environment).filter(([k]) => k !== 'NODE_V8_COVERAGE' && k !== 'NODE_TEST_CONTEXT')),
    });
    let lcov = null;
    try {
      lcov = readFileSync(out, 'utf8');
    } catch {
      lcov = null;
    }
    return { exitCode: r.status ?? 1, timedOut: r.error?.code === 'ETIMEDOUT', lcov };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The coverage document for a set of test files. Per source file the counts
 * are merged across test files by taking, for each function and line, the
 * maximum over runs: one file's denominators do not depend on which test ran.
 */
export function coverageDocument(runs, { repository, sha, root }) {
  if (!REPOSITORY.test(repository ?? '')) throw new Error('repository must be owner/name');
  if (!SHA1.test(sha ?? '')) throw new Error('sha must be 40 lowercase hex characters');
  const tests = [];
  const merged = new Map();
  const exclusions = new Map();
  const problems = new Set();
  for (const { testFile, exitCode, timedOut, lcov } of runs) {
    // A run is a repository module that `node --test` runs: usually a
    // *.test.mjs file, or a suite under fixtures/. Either way it is excluded
    // from the measured files below.
    const where = classifyPath(testFile, root);
    if (!where.file || where.reason === 'dependency') throw new Error('every run must be a repository test file');
    if (lcov === null) {
      problems.add('coverage-missing');
      tests.push({ testFile: where.file, exitCode: timedOut ? null : exitCode, symbols: [] });
      continue;
    }
    const parsed = parseLcov(lcov, root);
    for (const p of parsed.problems) problems.add(p);
    for (const e of parsed.exclusions) exclusions.set(e.file, e.reason);
    const own = parsed.files.find((f) => f.file === where.file);
    if (own) {
      parsed.files = parsed.files.filter((f) => f !== own);
      exclusions.set(own.file, 'test-file');
    }
    if (parsed.outside) problems.add('outside-repository');
    const symbols = new Set();
    for (const f of parsed.files) {
      for (const fn of f.functions) if (fn.hits > 0) symbols.add(symbolOf(f.file, fn));
      const prev = merged.get(f.file);
      if (!prev) merged.set(f.file, structuredClone(f));
      else {
        const functions = new Map(prev.functions.map((fn) => [symbolOf(f.file, fn), fn]));
        if (prev.lines.found !== f.lines.found || prev.functions.length !== f.functions.length || f.functions.some((fn) => !functions.has(symbolOf(f.file, fn))))
          problems.add('denominator-changed');
        prev.lines.found = Math.max(prev.lines.found, f.lines.found);
        prev.lines.hit = Math.max(prev.lines.hit, f.lines.hit);
        for (const fn of f.functions) {
          const key = symbolOf(f.file, fn);
          const prior = functions.get(key);
          functions.set(key, { ...fn, hits: Math.max(prior?.hits ?? 0, fn.hits) });
        }
        prev.functions = [...functions.values()];
      }
    }
    if (exitCode !== 0) problems.add('test-file-failed');
    tests.push({ testFile: where.file, exitCode: timedOut ? null : exitCode, symbols: [...symbols].sort() });
  }
  // Line hits are merged by maximum per file, which is a lower bound of the
  // union; function hits are exact per function. Branch counts are parsed and
  // checked but not recorded: Node's branch denominators vary between
  // identical runs (docs/intelligence/coverage.md), so they cannot be a
  // deterministic receipt.
  const files = [...merged.values()]
    .map((f) => ({
      file: f.file,
      lines: f.lines,
      functions: { found: f.functions.length, hit: f.functions.filter((fn) => fn.hits > 0).length },
      unexecuted: f.functions.filter((fn) => fn.hits === 0).map((fn) => symbolOf(f.file, fn)).sort(),
    }))
    .sort((a, b) => (a.file < b.file ? -1 : 1));
  const body = {
    schema: SCHEMA,
    claim: CLAIM,
    repository,
    sha,
    tool: { name: 'node-test-coverage', version: process.version },
    tests: tests.sort((a, b) => (a.testFile < b.testFile ? -1 : 1)),
    files,
    exclusions: [...exclusions.entries()].map(([file, reason]) => ({ file, reason })).sort((a, b) => (a.file < b.file ? -1 : 1)),
    problems: [...problems].sort(),
  };
  return { ...body, digest: sha256(canonical(body)) };
}

/** Test files that executed a symbol: the reverse map, derived, never stored separately. */
export function testsForSymbol(doc, symbol) {
  return doc.tests.filter((t) => t.symbols.includes(symbol)).map((t) => t.testFile);
}

const PROBLEMS = ['coverage-missing', 'test-file-failed', 'denominator-changed', 'outside-repository', 'record-outside-file', 'duplicate-file', 'unterminated-record', 'unknown-record', 'invalid-line', 'invalid-function', 'ambiguous-function', 'line-summary-mismatch', 'function-summary-mismatch', 'branch-summary-mismatch'];
const ratio = (v) => keysAre(v, ['found', 'hit']) && count(v.found) && count(v.hit) && v.hit <= v.found;

/** Problem codes for a coverage document; empty when valid. */
export function validateCoverage(doc) {
  if (!plain(doc)) return ['not-an-object'];
  const p = [];
  if (!keysAre(doc, ['schema', 'claim', 'repository', 'sha', 'tool', 'tests', 'files', 'exclusions', 'problems', 'digest'])) p.push('fields');
  if (doc.schema !== SCHEMA) p.push('schema');
  if (doc.claim !== CLAIM) p.push('claim');
  if (!REPOSITORY.test(doc.repository ?? '')) p.push('repository');
  if (!SHA1.test(doc.sha ?? '')) p.push('sha');
  if (!keysAre(doc.tool, ['name', 'version']) || doc.tool.name !== 'node-test-coverage' || !/^v\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(doc.tool.version)) p.push('tool');
  const sortedBy = (list, key) => canonical(list.map((x) => x?.[key])) === canonical([...new Set(list.map((x) => x?.[key]))].sort());
  if (!Array.isArray(doc.tests) || !sortedBy(doc.tests, 'testFile')) p.push('tests');
  else
    for (const t of doc.tests)
      if (
        !keysAre(t, ['testFile', 'exitCode', 'symbols']) ||
        !['test-file', undefined].includes(classifyPath(t.testFile ?? '', '/').reason) ||
        !classifyPath(t.testFile ?? '', '/').file ||
        !(t.exitCode === null || Number.isSafeInteger(t.exitCode)) ||
        !Array.isArray(t.symbols) ||
        !t.symbols.every((s) => SYMBOL.test(s)) ||
        canonical(t.symbols) !== canonical([...new Set(t.symbols)].sort())
      )
        p.push('test');
  if (!Array.isArray(doc.files) || !sortedBy(doc.files, 'file')) p.push('files');
  else
    for (const f of doc.files)
      if (
        !keysAre(f, ['file', 'lines', 'functions', 'unexecuted']) ||
        classifyPath(f.file ?? '', '/').reason !== undefined ||
        !ratio(f.lines) ||
        !ratio(f.functions) ||
        !Array.isArray(f.unexecuted) ||
        f.unexecuted.length !== f.functions.found - f.functions.hit ||
        !f.unexecuted.every((s) => SYMBOL.test(s) && s.startsWith(`${f.file}#`))
      )
        p.push('file');
  if (Array.isArray(doc.tests) && Array.isArray(doc.files) && doc.files.some((f) => doc.tests.some((t) => t?.testFile === f?.file))) p.push('test-file-measured');
  if (!Array.isArray(doc.exclusions) || !doc.exclusions.every((e) => keysAre(e, ['file', 'reason']) && EXCLUSION_REASONS.includes(e.reason) && typeof e.file === 'string')) p.push('exclusions');
  if (!Array.isArray(doc.problems) || !doc.problems.every((x) => PROBLEMS.includes(x)) || canonical(doc.problems) !== canonical([...new Set(doc.problems)].sort())) p.push('problems');
  // Every symbol a test executed belongs to a measured file and is not listed as unexecuted.
  if (Array.isArray(doc.tests) && Array.isArray(doc.files)) {
    const measured = new Map(doc.files.map((f) => [f.file, new Set(Array.isArray(f.unexecuted) ? f.unexecuted : [])]));
    for (const t of doc.tests)
      for (const s of Array.isArray(t?.symbols) ? t.symbols : []) {
        const file = s.slice(0, s.indexOf('#'));
        if (!measured.has(file) || measured.get(file).has(s)) p.push('symbol-inconsistent');
      }
  }
  if (!SHA256.test(doc.digest ?? '')) p.push('digest');
  else if (digestOf(doc) !== doc.digest) p.push('digest-mismatch');
  return [...new Set(p)];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  const take = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv.splice(i, 2)[1] : undefined;
  };
  try {
    const root = resolve(take('--root') ?? '.');
    const sha = take('--sha');
    const repository = take('--repository') ?? 'Scenographist/scenographist';
    const [out, ...testFiles] = argv;
    if (!out || testFiles.length === 0) throw new Error('usage');
    const runs = testFiles.map((t) => ({ testFile: t, ...runCovered(t, root) }));
    const doc = coverageDocument(runs, { repository, sha, root });
    writeFileSync(resolve(out), `${JSON.stringify(doc, null, 2)}\n`);
    for (const f of doc.files)
      console.log(`${f.file}: lines ${f.lines.hit}/${f.lines.found}, functions ${f.functions.hit}/${f.functions.found} (execution only)`);
    if (doc.problems.length) console.error(`coverage: problems ${doc.problems.join(', ')}`);
    process.exitCode = doc.problems.length ? 1 : 0;
  } catch {
    console.error('Usage: coverage.mjs <out.json> --sha <40-hex> <test-file>... [--root <dir>] (nothing written)');
    process.exitCode = 2;
  }
}
