import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { openingScheduleReceipt } from './opening-receipts.mjs';

const read = (name) => readFileSync(new URL(`./fixtures/opening-receipt/${name}`, import.meta.url));
const fixtureBytes = read('opening-fixture.json');
const expectedBytes = read('opening-expected.csv');
const testedSha = 'a'.repeat(40);
const build = (schedule = expectedBytes.toString('utf8'), fixture = fixtureBytes) =>
  openingScheduleReceipt({ fixtureBytes: fixture, expectedBytes, scheduleBytes: Buffer.from(schedule), testedSha, measuredAt: '2026-12-19T00:00:00Z' });
const result = (receipt, name) => receipt.measurements.find((item) => item.name === name);
const lines = expectedBytes.toString('utf8').trimEnd().split('\n');

test('the independent schedule binds source, expectation and actual with all four boundary triplets', () => {
  const receipt = build();
  assert.equal(receipt.outcome, 'passed');
  assert.equal(receipt.testedSha, testedSha);
  assert.equal(receipt.measurements.length, 221);
  assert.deepEqual(receipt.inputs.map((i) => i.role), ['expected', 'fixture', 'schedule']);
  assert.equal(receipt.receiver, null);
  for (const group of ['centre', 'end', 'head', 'sill']) {
    const exact = lines.find((line) => line.startsWith(`${group}-exact,`));
    assert.ok(exact.includes(',within host wall,'));
    const changed = exact.replace(',within host wall,', ',outside,');
    assert.equal(result(build(lines.join('\n').replace(exact, changed)), `opening.${group}-exact.fit`).outcome, 'fail');
  }
});

test('a shifted dimension, altered provenance and a reordered or duplicate row fail separately', () => {
  const first = lines[1].split(',');
  first[5] = '1000';
  first[15] = 'visual only';
  const drift = build([lines[0], first.join(','), ...lines.slice(2)].join('\n'));
  assert.deepEqual(result(drift, 'opening.centre-above.width'), {
    name: 'opening.centre-above.width', quantity: 'length', unit: 'm', expected: 1, actual: 1000, tolerance: 0, outcome: 'fail',
  });
  assert.equal(result(drift, 'opening.centre-above.provenance').outcome, 'fail');
  assert.equal(result(build([lines[0], lines[2], lines[1], ...lines.slice(3)].join('\n')), 'schedule.rows-in-order').outcome, 'fail');
  assert.equal(result(build([lines[0], lines[1], lines[1], ...lines.slice(3)].join('\n')), 'schedule.unique-rows').outcome, 'fail');
});

test('the receipt refuses ambiguous CSV quoting and misbound authored fixture rows', () => {
  assert.throws(() => build(lines.join('\n').replace('Boundary opening', '"Boundary "opening')), { code: 'MALFORMED_REPORT' });
  const fixture = JSON.parse(fixtureBytes);
  fixture.revision++;
  assert.throws(() => build(undefined, Buffer.from(JSON.stringify(fixture))), { code: 'MALFORMED_REPORT' });
});
