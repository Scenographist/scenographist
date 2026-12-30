// SCENO-INT-04 (#584). Run with `node --test scripts/intelligence/*.test.mjs`.
// The input fixture is a real Vitest 4.1.12 JSON report of six synthetic test
// files (pass, fail, skip, todo, nested, import error, beforeAll error,
// afterAll error, describe.skip, two tests with one title), with paths moved
// under /repo and messages replaced by fake secrets that must not come out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkString, parseJson } from './bounded-input.mjs';
import { assertionId, runFromEnv, safeFile, testEvents, validateTestEvents } from './test-events.mjs';

const here = new URL('./fixtures/test-events/', import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, here), 'utf8'));
const SHA = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const OPTS = { suite: 'client', testedSha: SHA, repository: 'Scenographist/scenographist', run: { id: '123456789', attempt: 2, job: 'validate' }, root: '/repo' };
const report = () => read('mixed.vitest.json');
const events = (r = report(), o = {}) => testEvents(r, { ...OPTS, ...o });
const codes = (doc) => doc.check.problems.map((p) => p.code);
const byTitle = (doc, ...titles) => doc.events.filter((e) => e.titlePath.join(' > ') === titles.join(' > '));

test('golden: the mixed report gives exactly the stored document, and it passes the closed check', () => {
  const doc = events();
  assert.deepEqual(doc, read('mixed.events.json'));
  assert.deepEqual(validateTestEvents(doc), []);
  assert.equal(doc.check.ok, true);
  assert.deepEqual(doc.counts, { files: 6, assertions: 11, passed: 5, skipped: 3, todo: 1, assertionFailures: 1, setupFailures: 3, setupBlocked: 1 });
});

test('skip, setup failure and assertion failure are told apart', () => {
  const doc = events();
  const file = (f) => doc.files.find((x) => x.file === `client/src/fixture/${f}.test.ts`).outcome;
  assert.equal(file('mixed'), 'failed');
  assert.equal(file('import-error'), 'setup-failure');
  assert.equal(file('before-all'), 'setup-failure');
  assert.equal(file('after-all'), 'setup-failure');
  assert.equal(file('describe-skip'), 'skipped');
  // Vitest says "skipped" for the test whose beforeAll threw; that is not a skip.
  assert.equal(report().testResults.find((r) => r.name.endsWith('before-all.test.ts')).assertionResults[0].status, 'skipped');
  assert.equal(byTitle(doc, 'one')[0].outcome, 'setup-blocked');
  assert.equal(byTitle(doc, 'group', 'skipped')[0].outcome, 'skipped');
  assert.equal(byTitle(doc, 'group', 'fails')[0].outcome, 'assertion-failure');
  assert.equal(byTitle(doc, 'group', 'later')[0].outcome, 'todo');
  // A test that passed before afterAll threw still passed.
  assert.equal(byTitle(doc, 'ran')[0].outcome, 'passed');
});

test('no raw logs: failure messages, file errors and runner paths do not come out', () => {
  const text = JSON.stringify(events());
  for (const leaked of ['ghp_', 'Bearer', 'password', '/home/runner', 'Cannot find module', 'AssertionError', 'teardown failed', '/repo/'])
    assert.ok(!text.includes(leaked), leaked);
});

test('IDs are stable: same tests in another order with other durations give the same document', () => {
  const r = report();
  r.testResults.reverse();
  for (const f of r.testResults) for (const a of f.assertionResults) if (a.duration !== undefined) a.duration += 0.0001;
  assert.deepEqual(events(r), events());
  // Bound to suite, file and title path: change any and the ID changes.
  const id = byTitle(events(), 'group', 'passes')[0].id;
  assert.equal(id, assertionId('client', 'client/src/fixture/mixed.test.ts', ['group', 'passes']));
  assert.notEqual(id, assertionId('worker', 'client/src/fixture/mixed.test.ts', ['group', 'passes']));
  assert.notEqual(id, assertionId('client', 'client/src/fixture/other.test.ts', ['group', 'passes']));
  assert.notEqual(id, assertionId('client', 'client/src/fixture/mixed.test.ts', ['group', 'passes ']));
  assert.notEqual(id, assertionId('client', 'client/src/fixture/mixed.test.ts', ['group passes']));
});

test('two tests with one title get occurrences 1 and 2 and different IDs, not a refusal', () => {
  const same = byTitle(events(), 'same').sort((a, b) => a.occurrence - b.occurrence);
  assert.deepEqual(same.map((e) => e.occurrence), [1, 2]);
  assert.notEqual(same[0].id, same[1].id);
});

test('revision-bound: the tested commit, repository, suite and run are required and checked', () => {
  assert.throws(() => events(report(), { testedSha: undefined }), /tested commit/);
  assert.throws(() => events(report(), { testedSha: SHA.slice(0, 39) }), /tested commit/);
  assert.throws(() => events(report(), { testedSha: SHA.toUpperCase() }), /tested commit/);
  assert.throws(() => events(report(), { repository: 'no-slash' }), /repository/);
  assert.throws(() => events(report(), { suite: 'e2e' }), /suite/);
  assert.throws(() => events(report(), { run: { id: '1', attempt: 0, job: 'x' } }), /run/);
  assert.throws(() => events(report(), { run: { id: '1', attempt: 1, job: 'x', extra: 1 } }), /run/);
  assert.equal(events(report(), { run: null }).run, null);
  assert.deepEqual(runFromEnv({ GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '3', GITHUB_JOB: 'validate' }), { id: '42', attempt: 3, job: 'validate' });
  assert.equal(runFromEnv({ GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '3' }), null);
  assert.equal(runFromEnv({ GITHUB_RUN_ID: '42; rm', GITHUB_RUN_ATTEMPT: '3', GITHUB_JOB: 'validate' }), null);
});

test('negative: not a Vitest report is refused', () => {
  assert.throws(() => events({}), /not a Vitest JSON report/);
  assert.throws(() => events({ testResults: {}, numTotalTests: 0 }), /not a Vitest JSON report/);
  assert.throws(() => events(null), /not a Vitest JSON report/);
});

test('negative: an empty report is a problem, not a green document', () => {
  const doc = events({ numTotalTests: 0, testResults: [] });
  assert.deepEqual(codes(doc), ['empty-report']);
  assert.equal(doc.check.ok, false);
});

test('negative: a file outside the checkout is dropped without repeating its path', () => {
  const r = report();
  r.testResults[0].name = '/etc/secret-dir/x.test.ts';
  r.testResults[1].name = '/repo/../outside/x.test.ts';
  r.testResults[2].name = '/repo/client/src/not-a-test.ts';
  const doc = events(r);
  assert.deepEqual(codes(doc), ['unsafe-path', 'unsafe-path', 'unsafe-path']);
  assert.ok(!JSON.stringify(doc).includes('secret-dir') && !JSON.stringify(doc).includes('outside'));
  assert.equal(safeFile('/repo/client/a.test.ts', '/repo'), 'client/a.test.ts');
  assert.equal(safeFile('client/./a.test.ts', '/repo'), null);
  assert.equal(safeFile('client//a.test.ts', '/repo'), null);
  assert.equal(safeFile('client/a.test.ts\n', '/repo'), null);
});

test('negative: a truncated or edited report fails the count check', () => {
  const r = report();
  r.testResults[0].assertionResults.pop();
  assert.ok(codes(events(r)).includes('count-mismatch'));
  const s = report();
  s.numFailedTests = 0;
  assert.ok(codes(events(s)).includes('count-mismatch'));
});

test('negative: unknown statuses and unusable titles are problems', () => {
  const r = report();
  r.testResults.find((f) => f.name.endsWith('mixed.test.ts')).assertionResults[0].status = 'flaky';
  r.testResults.find((f) => f.name.endsWith('after-all.test.ts')).status = 'weird';
  r.testResults.find((f) => f.name.endsWith('same-title.test.ts')).assertionResults[0].title = 7;
  const c = codes(events(r));
  for (const code of ['unknown-test-status', 'unknown-file-status', 'invalid-title']) assert.ok(c.includes(code), code);
  const lone = report();
  lone.testResults[0].assertionResults[0].title = 'half \ud83d pair';
  assert.ok(codes(events(lone)).includes('invalid-title'));
  const long = report();
  long.testResults[0].assertionResults[0].title = 'x'.repeat(20_001);
  assert.ok(codes(events(long)).includes('invalid-title'));
});

test('a title with invisible characters is written as visible text that the evidence readers accept', () => {
  const titled = (...titles) => ({ numTotalTests: titles.length, testResults: [{ name: '/repo/worker/test/a.test.ts', status: 'passed',
    assertionResults: titles.map((title) => ({ ancestorTitles: ['g'], title, status: 'passed', duration: 1 })) }] });
  const written = (...titles) => {
    const doc = events(titled(...titles), { suite: 'worker' });
    assert.deepEqual([doc.check.ok, validateTestEvents(doc)], [true, []]);
    assert.deepEqual(parseJson(JSON.stringify(doc)), doc);
    return doc.events.map((e) => e.titlePath[1]);
  };
  // The title in worker/test/spatial-meaning.test.ts that made every main report unreadable.
  assert.deepEqual(written('ar \u200f\u0661\u066b\u0662\u200f is 1.2 m'), ['ar \\u200f\u0661\u066b\u0662\\u200f is 1.2 m']);
  // Every character: what the reader or the closed schema refuses is spelled out.
  let escaped = 0;
  for (let c = 0; c < 0xd800; c++) {
    const ch = String.fromCharCode(c), control = c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029;
    let refused = false;
    try { checkString(ch); } catch { refused = true; }
    if (control) assert.deepEqual(written(`a${ch}b`), [`a\\u${c.toString(16).padStart(4, '0')}b`]);
    else if (refused) { escaped++; assert.deepEqual(written(ch), [`\\u${c.toString(16).padStart(4, '0')}`]); }
  }
  assert.equal(escaped, 12);
  assert.deepEqual(written('\ufeff'), ['\\ufeff']);
  // A title that already spells the escape out stays a separate test.
  assert.deepEqual(written('\u200f', '\\u200f'), ['\\u200f', '\\u200f']);
  // Both rules apply to one title: the mark is escaped and the artifact-check marker is masked.
  const [both] = written('ar \u200f PRIVATE-CANARY');
  assert.ok(both.startsWith('ar \\u200f ') && !both.includes('PRIVATE-CANARY'), both);
  // Two long titles that differ only at the end stay two tests, within the limit, and an escape can't push one past it.
  const long = written(`${'a'.repeat(400)}1`, `${'a'.repeat(400)}2`, `${'a'.repeat(299)}\u200f`);
  assert.equal(new Set(long).size, 3);
  for (const title of long) assert.match(title, /^a{260}\u2026 \(\d+ characters, [0-9a-f]{16}\)$/);
  assert.ok(long.includes(written(`${'a'.repeat(400)}1`)[0]));
  // The cut never leaves half of a character, and what is masked stays masked.
  assert.match(written(`${'a'.repeat(259)}${'\u{1f600}'.repeat(40)}`)[0], /^a{259}\u2026 /);
  assert.ok(!written(`${'a'.repeat(250)} PRIVATE-CANARY ${'b'.repeat(100)}`)[0].includes('PRIVATE'));
});

test('an empty title, which it.each([""]) gives, is named and does not cost the whole report', () => {
  // worker/test/request-grammar.test.ts has one since 25 December 2026; every Worker report after it was unusable.
  const file = {
    name: '/repo/client/src/x.test.ts', status: 'passed',
    assertionResults: ['', 'a word', '(empty title)'].map((title) => ({ ancestorTitles: ['refuses', ''], title, status: 'passed', duration: 1 })),
  };
  const doc = events({ numTotalTests: 3, testResults: [file] });
  assert.deepEqual(codes(doc), []);
  assert.deepEqual(validateTestEvents(doc), []);
  assert.equal(byTitle(doc, 'refuses', '(empty title)', 'a word').length, 1);
  // A test really called that keeps its own ID.
  const both = byTitle(doc, 'refuses', '(empty title)', '(empty title)');
  assert.deepEqual(both.map((e) => e.occurrence).sort(), [1, 2]);
  assert.notEqual(both[0].id, both[1].id);
});

test('closed check: unknown fields, conflicting IDs and inconsistent outcomes are rejected', () => {
  const golden = () => structuredClone(read('mixed.events.json'));
  const broken = (mutate) => {
    const d = golden();
    mutate(d);
    return validateTestEvents(d);
  };
  assert.notDeepEqual(broken((d) => (d.extra = 1)), []);
  assert.notDeepEqual(broken((d) => (d.events[0].message = 'x')), []);
  assert.notDeepEqual(broken((d) => (d.events[0].id = d.events[1].id)), []);
  assert.notDeepEqual(broken((d) => (d.events[0].id = `a_${'0'.repeat(32)}`)), []);
  assert.notDeepEqual(broken((d) => (d.testedSha = 'HEAD')), []);
  assert.notDeepEqual(broken((d) => (d.counts.passed += 1)), []);
  assert.notDeepEqual(broken((d) => (d.check.ok = false)), []);
  assert.notDeepEqual(broken((d) => d.check.problems.push({ code: 'made-up' })), []);
  assert.notDeepEqual(broken((d) => (d.events.find((e) => e.outcome === 'setup-blocked').outcome = 'skipped')), []);
  assert.notDeepEqual(broken((d) => (d.events.find((e) => e.outcome === 'skipped').durationMs = 0)), []);
  assert.notDeepEqual(broken((d) => (d.events.find((e) => e.occurrence === 2).occurrence = 3)), []);
  assert.notDeepEqual(broken((d) => (d.events[0].durationMs = -1)), []);
  assert.notDeepEqual(broken((d) => (d.files[0].file = '../x.test.ts')), []);
});

test('CLI: exit 0 for a consistent document, 1 with problems, 2 when nothing can be written; no input echoed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-events-'));
  const script = new URL('./test-events.mjs', import.meta.url).pathname;
  const env = { PATH: process.env.PATH, GITHUB_REPOSITORY: 'Scenographist/scenographist', GITHUB_RUN_ID: '7', GITHUB_RUN_ATTEMPT: '1', GITHUB_JOB: 'validate' };
  const run = (input, extra = []) => spawnSync(process.execPath, [script, input, join(dir, 'out.json'), '--suite', 'client', '--sha', SHA, '--root', '/repo', ...extra], { env, encoding: 'utf8' });

  const ok = run(new URL('mixed.vitest.json', here).pathname);
  assert.equal(ok.status, 0, ok.stderr);
  const written = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
  assert.deepEqual(written.run, { id: '7', attempt: 1, job: 'validate' });
  assert.deepEqual(validateTestEvents(written), []);

  writeFileSync(join(dir, 'empty.json'), JSON.stringify({ numTotalTests: 0, testResults: [] }));
  assert.equal(run(join(dir, 'empty.json')).status, 1);

  writeFileSync(join(dir, 'bad.json'), '{"secret-token-value": ');
  const bad = run(join(dir, 'bad.json'));
  assert.equal(bad.status, 2);
  assert.ok(!bad.stderr.includes('secret-token-value'), bad.stderr);
  assert.equal(run(new URL('mixed.vitest.json', here).pathname, ['--sha']).status, 2);
  assert.equal(spawnSync(process.execPath, [script, new URL('mixed.vitest.json', here).pathname, join(dir, 'o.json'), '--suite', 'client', '--root', '/repo'], { env, encoding: 'utf8' }).status, 2);
});

test('the module has no npm dependencies (CI runs it before or without npm ci)', () => {
  // Follows relative imports: every module it loads imports only node: built-ins or other local modules.
  const seen = new Set();
  const visit = (url) => {
    if (seen.has(url.href)) return;
    seen.add(url.href);
    const imports = readFileSync(url, 'utf8').match(/^(?:import|export) [^;]*? from '[^']+';$/gms) ?? [];
    for (const line of imports) {
      const spec = /from '([^']+)'/.exec(line)[1];
      if (spec.startsWith('.')) visit(new URL(spec, url));
      else assert.match(spec, /^node:/, `${url.pathname}: ${spec}`);
    }
  };
  visit(new URL('./test-events.mjs', import.meta.url));
  assert.ok(seen.size >= 2, 'reached the shared validator');
});

test('validateTestEvents runs the shared closed schema (#583) before its own checks', () => {
  const doc = read('mixed.events.json');
  assert.deepEqual(validateTestEvents(doc), []);
  const errors = validateTestEvents({ ...doc, extra: 1 });
  assert.ok(errors.includes('UNKNOWN_FIELD at /'), errors.join('; '));
  assert.ok(validateTestEvents({ ...doc, events: [{ ...doc.events[0], durationMs: Number.NaN }, ...doc.events.slice(1)] }).some((e) => e.startsWith('NON_FINITE_NUMBER at /events/0')));
});
