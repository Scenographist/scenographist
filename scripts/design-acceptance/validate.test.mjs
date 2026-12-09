import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checks, flows, requirements } from './requirements.mjs';
import { validateInventory } from './validate.mjs';

function fixture() {
  return { version: 1, boards: requirements().map((row, i) => ({
    key: row.key, nativeId: 'synthetic-' + i,
    privateUrl: 'https://claude.ai/chat/synthetic-design#artboard-synthetic-' + i,
    width: row.width, height: row.height, frameObservedVia: 'editor-properties',
    visibility: 'only-you', checks: row.checks, physicalEvidence: 'not-run',
  })) };
}

test('the five named sets and continuous site visit cover the required frame grids', () => {
  const rows = requirements();
  assert.deepEqual(flows.map(flow => flow.title), ['First project', 'Experience Studio', 'Review and installation', 'Super Admin', 'Connect', 'Continuous site visit']);
  assert.equal(rows.filter(row => row.issue === 149).length, 70);
  assert.equal(rows.filter(row => row.issue === 158).length, 45);
  assert.equal(new Set(rows.map(row => row.key)).size, 115);
  for (const row of rows) for (const id of row.checks) assert.ok(checks[id]);
  assert.equal(validateInventory(fixture()).valid, true);
});

test('missing, duplicated and reused native artboards cannot stand in for required states', () => {
  const missing = fixture(); missing.boards.pop();
  assert.ok(validateInventory(missing).problems.some(p => p.code === 'missing-board'));
  const duplicate = fixture(); duplicate.boards.push(duplicate.boards[0]);
  assert.ok(validateInventory(duplicate).problems.some(p => p.code === 'duplicate-board'));
  const reused = fixture(); reused.boards[1].nativeId = reused.boards[0].nativeId;
  assert.ok(validateInventory(reused).problems.some(p => p.code === 'reused-native-id'));
});

test('a dimension label or responsive viewport is not a recorded native frame', () => {
  const wrongSize = fixture(); wrongSize.boards[0].width = 1200;
  assert.ok(validateInventory(wrongSize).problems.some(p => p.code === 'wrong-native-frame'));
  const labelOnly = fixture(); labelOnly.boards[0].frameObservedVia = 'caption';
  assert.ok(validateInventory(labelOnly).problems.some(p => p.code === 'unverified-native-frame'));
});

test('each board needs a private native link and its implementation check mappings', () => {
  const input = fixture(); input.boards[0].privateUrl = 'https://example.test/public';
  input.boards[1].visibility = 'public'; input.boards[2].checks = [];
  const codes = validateInventory(input).problems.map(p => p.code);
  assert.ok(codes.includes('invalid-private-link'));
  assert.ok(codes.includes('private-setting-unverified'));
  assert.ok(codes.includes('missing-check-mapping'));
});

test('native Design prototype links retain the artboard identity', () => {
  const input = fixture();
  input.boards[0].privateUrl = 'https://claude.ai/chat/synthetic-design#play-' + input.boards[0].nativeId;
  assert.equal(validateInventory(input).valid, true);
  input.boards[0].privateUrl = 'https://claude.ai/chat/synthetic-design#play-another-artboard';
  assert.ok(validateInventory(input).problems.some(p => p.code === 'invalid-private-link'));
  input.boards[0].privateUrl = 'https://claude.ai/chat/synthetic-design#page-' + input.boards[0].nativeId;
  assert.ok(validateInventory(input).problems.some(p => p.code === 'invalid-private-link'));
});

test('phone and tablet boards explicitly separate physical-device evidence', () => {
  const input = fixture();
  const phone = input.boards.find(board => board.key === '158.SV.P320.markup');
  delete phone.physicalEvidence;
  assert.ok(validateInventory(input).problems.some(p => p.key === phone.key && p.code === 'device-status-missing'));
});

test('malformed private input never appears in the publishable diagnostic', () => {
  const secret = 'PRIVATE-INPUT-NOT-FOR-PUBLIC-REPORTS';
  const input = fixture(); input.boards.push({ key: secret, privateUrl: secret });
  input.boards[0].privateUrl = secret; input.boards[1].nativeId = '';
  const result = validateInventory(input);
  assert.equal(result.valid, false);
  assert.equal(JSON.stringify(result).includes(secret), false);
  for (const value of [null, [], {}, { version: 2, boards: [] }, { version: 1, boards: [null] }]) {
    assert.equal(validateInventory(value).valid, false);
  }
});
