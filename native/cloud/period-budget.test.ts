import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FixturePeriodBudget, type FixtureCaps, type FixtureReserve } from './period-budget';

const hour = 3_600_000;
const start = Date.UTC(2026, 11, 31, 23);
const caps: FixtureCaps = {
  approval: 'synthetic-fixture', currency: 'XTS', dailyMicros: 100, monthlyMicros: 170,
  concurrentNodes: 1, maximumLifetimeMs: 12 * hour,
};
const reserve = (patch: Partial<FixtureReserve> = {}): FixtureReserve => ({
  id: 'fixture-1', kind: 'node', currency: 'XTS', fromMs: start, untilMs: start + 2 * hour,
  providerMicros: 60, storageMicros: 0, operationsMicros: 0, ...patch,
});

test('rejects without fixture caps, validates lifetime and accounts for control-plane-only spend', () => {
  const disabled = new FixturePeriodBudget(null);
  assert.equal(disabled.reserve(reserve()), false);
  assert.equal(disabled.alerts[0].reason, 'missing fixture policy');
  const budget = new FixturePeriodBudget(caps);
  assert.equal(budget.reserve(reserve({ untilMs: start + 13 * hour })), false);
  assert.equal(budget.reserve(reserve({ kind: 'control-plane', providerMicros: 0, storageMicros: 70, operationsMicros: 31 })), false);
  assert.deepEqual(budget.alerts.map(row => row.reason), ['maximum lifetime', 'daily limit']);
});

test('charges on both sides of a day/month boundary and keeps cost holds after capacity closes', () => {
  const budget = new FixturePeriodBudget(caps);
  assert.equal(budget.reserve(reserve()), true);
  assert.equal(budget.reserve(reserve()), true);
  assert.equal(budget.reserve(reserve({ providerMicros: 61 })), false);
  assert.equal(budget.reserve(reserve({ id: 'fixture-2', providerMicros: 0 })), false);
  budget.closeCapacity('fixture-1', start + hour);
  assert.equal(budget.reserve(reserve({ id: 'fixture-2', fromMs: start + hour, providerMicros: 41 })), false);
  assert.equal(budget.reserve(reserve({ id: 'fixture-2', fromMs: start + hour, providerMicros: 40 })), true);
  assert.equal(budget.reserve(reserve({ id: 'fixture-3', fromMs: start + 25 * hour, untilMs: start + 26 * hour, providerMicros: 71 })), false);
  assert.deepEqual(budget.alerts.map(row => row.reason), ['changed reservation', 'concurrent nodes', 'daily limit', 'monthly limit']);
});
