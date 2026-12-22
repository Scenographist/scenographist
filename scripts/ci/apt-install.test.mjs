import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = new URL('./apt-install.sh', import.meta.url).pathname;
const AZURE = 'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n';
const ARCHIVE = 'http://archive.ubuntu.com/ubuntu/\tpriority:2\n';

/**
 * Run the script against a stand-in apt-get. `download` is the shell run for each
 * --download-only call; $MIRRORS names the mirror list the script edits.
 */
function run({ download, mirrors = AZURE + ARCHIVE, args = ['blender', 'python3-numpy'], limit = '1' }) {
  const dir = mkdtempSync(join(tmpdir(), 'apt-install-'));
  const list = join(dir, 'mirrors.txt'), log = join(dir, 'log');
  if (mirrors !== null) writeFileSync(list, mirrors);
  writeFileSync(log, '');
  // Never the machine's own: a GitHub runner has a real Microsoft source there.
  const sources = join(dir, 'sources.list.d');
  mkdirSync(sources);
  writeFileSync(join(sources, 'microsoft-prod.list'), 'deb https://packages.microsoft.com/ubuntu noble main\n');
  const stub = (name, body) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  stub('sudo', 'exec "$@"');
  stub('apt-get', `echo "$*" >> '${log}'\ncase "$*" in *--download-only*) ${download} ;; esac`);
  const result = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, MIRRORS: list, APT_MIRRORS_FILE: list, APT_SOURCES_DIR: sources, APT_FIRST_LIMIT_SECONDS: limit },
  });
  return { ...result, sources: readdirSync(sources), calls: readFileSync(log, 'utf8').trim().split('\n'), mirrors: existsSync(list) ? readFileSync(list, 'utf8') : null };
}
const DOWNLOAD = 'install -y --no-install-recommends --download-only blender python3-numpy';
const INSTALL = 'install -y --no-install-recommends blender python3-numpy';

test('a normal download installs once and leaves the mirrors alone', () => {
  const r = run({ download: 'true', limit: '30' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, ['update', DOWNLOAD, INSTALL]);
  assert.equal(r.mirrors, AZURE + ARCHIVE);
  assert.deepEqual(r.sources, []); // The unused Microsoft source is dropped first.
  assert.doesNotMatch(r.stdout, /::warning::/);
});

test('a download past the limit is stopped, and the rest comes from the archive', () => {
  // Slow for as long as the Azure mirror is listed.
  const r = run({ download: 'if grep -q azure "$MIRRORS"; then exec sleep 60; fi' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, ['update', DOWNLOAD, 'update', DOWNLOAD, INSTALL]);
  assert.equal(r.mirrors, ARCHIVE);
  assert.match(r.stdout, /::warning::.*without the Azure mirror/);
});

test('a missing mirror list, or one naming only Azure, gets one plain retry', () => {
  for (const mirrors of [null, AZURE]) {
    const r = run({ download: `n="$MIRRORS.n"; [[ -f "$n" ]] || { touch "$n"; exit 100; }`, mirrors });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.calls, ['update', DOWNLOAD, 'update', DOWNLOAD, INSTALL]);
    assert.equal(r.mirrors, mirrors);
  }
});

test('a download that fails twice fails the job and installs nothing', () => {
  const r = run({ download: 'exit 100' });
  assert.equal(r.status, 100);
  assert.ok(!r.calls.includes(INSTALL));
});

test('no packages is a usage error', () => {
  assert.equal(run({ download: 'true', args: [] }).status, 2);
});

test('workflows install Ubuntu packages through this script', () => {
  const dir = new URL('../../.github/workflows/', import.meta.url);
  const text = readdirSync(dir).filter((n) => n.endsWith('.yml')).map((n) => readFileSync(new URL(n, dir), 'utf8')).join('\n');
  assert.doesNotMatch(text, /apt-get install/);
  assert.match(text, /bash scripts\/ci\/apt-install\.sh blender python3-numpy/);
});
