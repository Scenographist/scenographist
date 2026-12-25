import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('ci.yml: a newer push cancels a pull request run, never a running main run', () => {
  const text = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const block = /^concurrency:\n((?: .*\n)+)/m.exec(text)?.[1] ?? '';
  assert.match(block, /^ {2}group: ci-\$\{\{ github\.ref \}\}$/m);
  assert.match(block, /^ {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);
  assert.equal(text.match(/^ *cancel-in-progress:/gm).length, 1, 'no job sets its own');
});
