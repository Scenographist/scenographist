// Mutation intelligence (SCENO-INT-26, #606). The target is
// fixtures/mutation/sample.mjs, whose tests deliberately leave gaps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAIM, REPLACEMENTS, apply, canonical, mutantId, mutate, parses, sites, validateMutation } from './mutation.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../..');
const SHA = '9'.repeat(40);
const TARGET = 'scripts/intelligence/fixtures/mutation/sample.mjs';
const TESTS = ['scripts/intelligence/fixtures/mutation/sample.suite.mjs'];
const source = readFileSync(join(ROOT, TARGET), 'utf8');

test('sites skip comments, strings, template text, regexes and property names', () => {
  assert.deepEqual(
    sites(source).map((s) => `${s.line}:${s.column} ${s.original}`),
    ['4:40 <', '4:54 >', '5:37 >=', '7:12 &&', '10:40 ===', '11:38 ===', '13:12 !=='],
  );
  const s = (code) => sites(code).map((x) => x.original);
  assert.deepEqual(s('a => b; a >>> 1; a >>= 2; a ?? b; a?.b'), []);
  assert.deepEqual(s('const r = /a<b/g; const d = a / b < c;'), ['<']);
  assert.deepEqual(s('x = `${a < b}` + "c <= d"; // e > f'), ['<']);
  assert.deepEqual(s('return /x&&y/.test(v) && ok'), ['&&']);
  assert.deepEqual(s('f(true, { true: 1, k: false })'), ['true', 'false']);
});

test('each replacement is fixed and applied at exactly one site', () => {
  const [first] = sites(source);
  const mutated = apply(source, first);
  assert.equal(mutated.length, source.length + 1);
  assert.ok(mutated.includes('x <= lo'));
  assert.equal(mutantId(TARGET, first), mutantId(TARGET, first));
  assert.notEqual(mutantId(TARGET, first), mutantId('other.mjs', first));
  assert.deepEqual(Object.keys(REPLACEMENTS).sort(), ['!=', '!==', '<', '<=', '==', '===', '>', '>=', '&&', '||', 'false', 'true'].sort());
  const dir = mkdtempSync(join(tmpdir(), 'mutation-parse-'));
  try {
    assert.equal(parses('export const a = 1 < 2;', dir), true);
    assert.equal(parses('export const a = 1 <;', dir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a real mutation run: every mutant is accounted for, survivors are named', () => {
  const doc = mutate({ root: ROOT, target: TARGET, testFiles: TESTS, repository: 'Scenographist/scenographist', sha: SHA });
  assert.deepEqual(validateMutation(doc), []);
  assert.equal(doc.claim, CLAIM);
  assert.equal(doc.baseline, 'passed');
  assert.deepEqual(doc.counts, { generated: 7, excluded: 0, tested: 7, killed: 1, survived: 6, timedOut: 0 });
  const outcome = Object.fromEntries(doc.mutants.map((m) => [`${m.line}:${m.column}`, m.outcome]));
  // Killed: label() is tested on both branches of `n === 1`.
  assert.equal(outcome['10:40'], 'killed');
  // Survivors, each for a stated reason:
  assert.equal(outcome['4:40'], 'survived'); // equivalent: clamp(lo, lo, hi) is lo either way
  assert.equal(outcome['4:54'], 'survived'); // equivalent: clamp(hi, lo, hi) is hi either way
  assert.equal(outcome['5:37'], 'survived'); // isAdult(18) is never tested
  assert.equal(outcome['7:12'], 'survived'); // both() is only called with true, true
  assert.equal(outcome['11:38'], 'survived'); // flag is never read by a test
  assert.equal(outcome['13:12'], 'survived'); // unused() is never called
  // The source on disk is unchanged: mutants are loaded, never written over it.
  assert.equal(readFileSync(join(ROOT, TARGET), 'utf8'), source);
  assert.equal(doc.target.sourceDigest, createHash('sha256').update(source).digest('hex'));
});

test('a budget excludes the later mutants by position, still counted in the denominator', () => {
  const doc = mutate({ root: ROOT, target: TARGET, testFiles: TESTS, repository: 'Scenographist/scenographist', sha: SHA, max: 2 });
  assert.deepEqual(validateMutation(doc), []);
  assert.deepEqual(doc.counts, { generated: 7, excluded: 5, tested: 2, killed: 0, survived: 2, timedOut: 0 });
  assert.ok(doc.mutants.slice(2).every((m) => m.outcome === 'excluded' && m.exclusion === 'budget'));
});

test('a failing baseline mutates nothing', () => {
  const doc = mutate({ root: ROOT, target: TARGET, testFiles: ['scripts/intelligence/fixtures/mutation/missing.suite.mjs'], repository: 'Scenographist/scenographist', sha: SHA });
  assert.equal(doc.baseline, 'failed');
  assert.equal(doc.counts, null);
  assert.deepEqual(doc.mutants, []);
  assert.deepEqual(validateMutation(doc), []);
  assert.throws(() => mutate({ root: ROOT, target: '../outside.mjs', testFiles: TESTS, repository: 'Scenographist/scenographist', sha: SHA }), /target/);
  assert.throws(() => mutate({ root: ROOT, target: TARGET, testFiles: [TARGET], repository: 'Scenographist/scenographist', sha: SHA }), /test files/);
});

test('the validator refuses broken denominators, correctness claims and tampering', () => {
  const doc = mutate({ root: ROOT, target: TARGET, testFiles: TESTS, repository: 'Scenographist/scenographist', sha: SHA, max: 1 });
  const reseal = (v) => {
    const { digest: _d, ...rest } = v;
    return { ...rest, digest: createHash('sha256').update(canonical(rest)).digest('hex') };
  };
  const bad = [
    ['denominator', reseal({ ...doc, counts: { ...doc.counts, generated: 6 } }), 'denominators'],
    ['counts vs mutants', reseal({ ...doc, counts: { ...doc.counts, survived: 0, killed: 1 } }), 'counts-mismatch'],
    ['claim', reseal({ ...doc, claim: 'correct' }), 'claim'],
    ['extra field', reseal({ ...doc, score: 1 }), 'fields'],
    ['excluded without reason', reseal({ ...doc, mutants: doc.mutants.map((m, i) => (i === 1 ? { ...m, exclusion: null } : m)) }), 'mutant'],
    ['wrong replacement', reseal({ ...doc, mutants: doc.mutants.map((m, i) => (i === 0 ? { ...m, replacement: '>' } : m)) }), 'mutant'],
    ['tampered', { ...doc, sha: '8'.repeat(40) }, 'digest-mismatch'],
    ['failed baseline with results', reseal({ ...doc, baseline: 'failed' }), 'baseline-failed-with-results'],
  ];
  for (const [name, value, code] of bad) assert.ok(validateMutation(value).includes(code), `${name}: ${validateMutation(value)}`);
});
