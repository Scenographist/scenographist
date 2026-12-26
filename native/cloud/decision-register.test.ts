/** #439: the owner's table names every key of the register once, and records no decision. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const page = readFileSync(new URL('../../docs/gpu-decision-register.md', import.meta.url), 'utf8');
/** The keys of the register in #439, read on 25 December 2026. D30 is not used. */
const KEYS = ['D1', 'D22', 'D23', 'D10a', 'D10b', 'D24', 'D2a', 'D2b', 'D3', 'D5', 'D7', 'D11', 'D13', 'D14', 'D17a', 'D17b', 'D20 (logs)', 'D31',
  'D4', 'D6', 'D8', 'D9', 'D10c', 'D12', 'D15', 'D16', 'D18', 'D19', 'D20 (rest)', 'D21', 'D25', 'D26', 'D27', 'D28', 'D29', 'FFmpeg'];

test('the table has one full row for each key, in the order of the register', () => {
  const table = page.slice(page.indexOf('## Every key in one table'), page.indexOf('### Shortest path')).split('\n').filter(l => /^\| (?:D\d|FFmpeg)/.test(l)).map(l => l.split('|').slice(1, -1).map(c => c.trim()));
  assert.deepEqual(table.map(r => r[0]), KEYS);
  assert.ok(table.every(r => r.length === 4 && r.every(Boolean)));
  assert.match(page, /\*\*That register is the only place a decision counts\.\*\*/);
});
