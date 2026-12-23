import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CASES, SUPPORTING, inspectTestResult } from './ci24.mjs';

const result = (line, counts) => ({
  status: 0,
  stdout: `TAP version 13\n${line}\n${Object.entries(counts).map(([key, value]) => `# ${key} ${value}`).join('\n')}\n`,
});
const onePass = { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 };

test('the qualification requires every named test to have actually passed', () => {
  assert.equal(inspectTestResult(result('ok 1 - expected', onePass), ['expected']), 'passed');
  assert.equal(inspectTestResult(result('ok 1 - another test', onePass), ['expected']), 'incomplete');
  assert.equal(inspectTestResult(result('', { ...onePass, tests: 0, pass: 0 }), ['expected']), 'incomplete');
  assert.equal(inspectTestResult(result('ok 1 - expected # SKIP', { ...onePass, pass: 0, skipped: 1 }), ['expected']), 'incomplete');
  assert.equal(inspectTestResult(result('ok 1 - expected # TODO', { ...onePass, pass: 0, todo: 1 }), ['expected']), 'incomplete');
  assert.equal(inspectTestResult({ ...result('not ok 1 - expected', onePass), status: 1 }, ['expected']), 'failed');
  assert.equal(inspectTestResult({ stdout: '', status: null, signal: 'SIGTERM' }, ['expected']), 'incomplete');
});

test('the twelve cases are all there, and every test they name exists exactly once', () => {
  assert.deepEqual(CASES.map((c) => c.id), Array.from({ length: 12 }, (_, i) => i + 1));
  for (const [file, ...names] of [...CASES.flatMap((c) => c.groups), ...SUPPORTING]) {
    assert.ok(names.length > 0, file);
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    const declared = [...source.matchAll(/^test\((['"])(.*?)\1, /gm)].map((m) => m[2]);
    for (const name of names) assert.equal(declared.filter((d) => d === name).length, 1, `${file}: ${name}`);
  }
});
