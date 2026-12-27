/** Every page has a row in the accessibility record, with a test that scans it (#1337). */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { APP, OUTPUT, SOURCE, SWEEP, render, routes } from '../inventory/page-accessibility.mjs';

const root = new URL('../../', import.meta.url), read = (p) => readFileSync(new URL(p, root), 'utf8');
const record = JSON.parse(read(SOURCE)), listed = record.pages.map((p) => p.route);

test('every route and public page is listed once, and nothing else', () => {
  const statics = readdirSync(new URL('client/public/', root)).filter((f) => f.endsWith('.html')).map((f) => `/${f}`);
  assert.deepEqual([...listed].sort(), [...routes(read(APP)), ...statics].sort());
  assert.equal(read(OUTPUT), render(record), 'stale: run node scripts/inventory/page-accessibility.mjs');
});

test('a new route is noticed', () => {
  assert.deepEqual(routes('<Route path="/new" component={X} /> <Route\n path="/other/:id">'), ['/new', '/other/:id']);
  assert.deepEqual(routes(String.raw`const review = /^\/review\/([^/]+)\/?$/.exec(location);`), ['/review/:token']);
});

test('each named test scans a page', () => {
  for (const file of new Set([SWEEP, ...record.pages.map((p) => p.test).filter(Boolean)])) assert.match(read(file), /new AxeBuilder\(/, file);
});

test('each scanned page names the heading that proves it opened', () => {
  for (const p of record.pages) assert.equal(Boolean(p.heading), !p.test, p.route);
  for (const p of record.pages.filter((x) => x.who === 'owner')) assert.notEqual(p.heading, 'Sign in to continue', p.route);
});
