/** docs/screen-contracts.md names only routes the Worker has. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const ROUTE = /\b(?:GET|POST|PUT|PATCH|DELETE) \/api\/[^\s`",?]+/g;

test('every route in the register exists, and has an access rule', () => {
  const known = new Set([...read('worker/test/access-matrix.test.ts').matchAll(/^\s*"((?:GET|POST|PUT|PATCH|DELETE) \/api\/[^"]+)": "/gm)].map((m) => m[1]));
  const named = new Set(read('docs/screen-contracts.md').match(ROUTE));
  assert.ok(known.size > 100 && named.size > 30, `${known.size} known, ${named.size} named`);
  assert.deepEqual([...named].filter((route) => !known.has(route)), []);
});

test('every row has all its columns', () => {
  const rows = read('docs/screen-contracts.md').split('\n').filter((line) => line.startsWith('|'));
  assert.deepEqual(rows.filter((row) => row.split('|').length !== 10), []);
});
