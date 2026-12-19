// Deliberately incomplete tests for sample.mjs: the gaps are what the
// mutation and coverage tests expect to find.
import test from 'node:test';
import assert from 'node:assert/strict';
import { both, clamp, isAdult, label, pattern } from './sample.mjs';

test('clamp at and beyond both bounds', () => {
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(0, 0, 10), 0);
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(10, 0, 10), 10);
  assert.equal(clamp(11, 0, 10), 10);
});
test('isAdult away from the boundary only', () => {
  assert.equal(isAdult(30), true);
  assert.equal(isAdult(5), false);
});
test('both with true inputs only', () => {
  assert.equal(both(true, true), true);
});
test('label and pattern', () => {
  assert.equal(label(1), 'count one <= 1');
  assert.equal(label(2), 'count many <= 2');
  assert.ok(pattern.test('<='));
});
