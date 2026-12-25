import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = new URL('./drop-microsoft-apt.sh', import.meta.url);
const root = new URL('../..', import.meta.url);

function run(dir) {
  return spawnSync('bash', [script.pathname, dir], { encoding: 'utf8' });
}

test('drops Microsoft apt sources and leaves the Ubuntu archive source', () => {
  const dir = mkdtempSync(join(tmpdir(), 'microsoft-apt-'));
  writeFileSync(join(dir, 'microsoft-prod.list'), 'deb [arch=amd64] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n');
  writeFileSync(join(dir, 'microsoft-prod.sources'), 'URIs: https://packages.microsoft.com/ubuntu/24.04/prod\n');
  writeFileSync(join(dir, 'ubuntu.sources'), 'URIs: http://archive.ubuntu.com/ubuntu\n');
  const result = run(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(dir, 'microsoft-prod.list')), false);
  assert.equal(existsSync(join(dir, 'microsoft-prod.sources')), false);
  assert.equal(readFileSync(join(dir, 'ubuntu.sources'), 'utf8'), 'URIs: http://archive.ubuntu.com/ubuntu\n');
  assert.match(result.stdout, /Removed 2 apt source/);
});

test('succeeds when the apt source directory is absent', () => {
  const result = run(join(tmpdir(), 'missing-microsoft-apt-sources'));
  assert.equal(result.status, 0, result.stderr);
});

test('every CI apt install drops the unused Microsoft source first', () => {
  const workflows = readdirSync(new URL('.github/workflows/', root)).filter((name) => name.endsWith('.yml'));
  const installs = [];
  for (const name of workflows) {
    const text = readFileSync(new URL(`.github/workflows/${name}`, root), 'utf8');
    for (const line of text.split('\n')) {
      // Only through the two scripts below, never directly.
      assert.doesNotMatch(line, /playwright install|install-deps|apt-get/, `${name}: ${line.trim()}`);
      if (/scripts\/ci\/(playwright|apt)-install\.sh/.test(line)) installs.push(line);
    }
  }
  assert.ok(installs.length > 0);
  for (const name of ['playwright-install.sh', 'apt-install.sh']) {
    const commands = readFileSync(new URL(`scripts/ci/${name}`, root), 'utf8').split('\n').filter((line) => !line.startsWith('#')).join('\n');
    const drop = commands.indexOf('/drop-microsoft-apt.sh"');
    assert.ok(drop > 0 && drop < commands.search(/apt-get|install-deps/), name);
  }
});
