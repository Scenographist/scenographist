// The advisory Firefox and WebKit lane (#476) stays advisory and in step with
// playwright.portable.config.ts. Reads the repository only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const workflow = read('.github/workflows/portable-browsers.yml');
const config = read('playwright.portable.config.ts');
const specs = [...config.matchAll(/'\*\*\/([\w-]+\.spec\.ts)'/g)].map(m => `tests/e2e/${m[1]}`);
const paths = [...workflow.matchAll(/^ {6}- '([^']+)'$/gm)].map(m => m[1]);

test('a pull request runs the lane when the lane or one of its journeys changes', () => {
  assert.ok(specs.length >= 3);
  assert.deepEqual([...paths].sort(), ['.github/workflows/portable-browsers.yml', 'playwright.portable.config.ts', ...specs].sort());
});

test('every journey is tagged, and none needs a Chromium protocol session', () => {
  for (const spec of specs) {
    const source = read(spec);
    assert.match(source, /tag: [^}]*'@portable-browser'/, spec);
    assert.doesNotMatch(source, /newCDPSession/, spec);
  }
});

test('the lane runs exactly Firefox and WebKit, with no retry and no early stop', () => {
  const command = workflow.match(/- run: (npx playwright test .+)$/m)[1];
  assert.equal(command, 'npx playwright test -c playwright.portable.config.ts --project=firefox --project=webkit');
  for (const name of ['firefox', 'webkit']) {
    assert.ok(config.includes(`name: '${name}', testMatch, grep, use: { browserName: '${name}' }`), name);
  }
  assert.doesNotMatch(config, /retries/);
});

test('the lane is nightly and advisory: ci-gate does not know it, and it cannot hide a failure', () => {
  assert.match(workflow, /schedule:\n {4}- cron: '\d+ \d+ \* \* \*'/);
  assert.doesNotMatch(workflow, /continue-on-error/);
  for (const file of ['.github/workflows/ci.yml', 'scripts/ci/gate.mjs']) assert.ok(!read(file).includes('portable-browsers'), file);
});
