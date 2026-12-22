import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectTestResult } from './ci24.mjs';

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
