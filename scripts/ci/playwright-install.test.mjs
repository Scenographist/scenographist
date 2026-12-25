import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = new URL('./playwright-install.sh', import.meta.url).pathname;
const AZURE = 'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n';
const ARCHIVE = 'http://archive.ubuntu.com/ubuntu/\tpriority:2\n';

/** Run the script against a stand-in Playwright. `deps` and `install` are the shell run for its two calls. */
function run({ deps = 'true', install = 'true', mirrors = AZURE + ARCHIVE, args = ['chromium'], limit = '1', system = 'Linux' }) {
  const dir = mkdtempSync(join(tmpdir(), 'playwright-install-'));
  const list = join(dir, 'mirrors.txt'), log = join(dir, 'log'), conf = join(dir, 'apt.conf.d'), sources = join(dir, 'sources.list.d');
  if (mirrors !== null) writeFileSync(list, mirrors);
  writeFileSync(log, '');
  mkdirSync(conf);
  mkdirSync(sources);
  writeFileSync(join(sources, 'microsoft-prod.list'), 'deb https://packages.microsoft.com/ubuntu noble main\n');
  const stub = (name, body) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  stub('sudo', 'exec "$@"');
  stub('uname', `echo ${system}`);
  // Each call is logged with apt's mode at that moment.
  stub('playwright', `echo "$* | $(cat '${conf}'/* 2>/dev/null)" >> '${log}'\ncase "$1" in install-deps) ${deps} ;; install) ${install} ;; esac`);
  const result = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, MIRRORS: list, APT_MIRRORS_FILE: list, APT_SOURCES_DIR: sources, APT_CONF_DIR: conf, PLAYWRIGHT_BIN: join(dir, 'playwright'), APT_FIRST_LIMIT_SECONDS: limit },
  });
  return { ...result, sources: readdirSync(sources), conf: readdirSync(conf), calls: readFileSync(log, 'utf8').trim().split('\n'), mirrors: existsSync(list) ? readFileSync(list, 'utf8') : null };
}
const DOWNLOAD = 'install-deps chromium | APT::Get::Download-Only "true";';
const INSTALL = 'install --with-deps chromium | ';

test('a normal run downloads only, then installs with apt back to normal', () => {
  const r = run({ limit: '30' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls.map((c) => c.trimEnd()), [DOWNLOAD, INSTALL.trimEnd()]);
  assert.equal(r.mirrors, AZURE + ARCHIVE);
  assert.deepEqual([r.sources, r.conf], [[], []]);
  assert.doesNotMatch(r.stdout, /::warning::/);
});

test('a download past the limit is stopped, and the install runs without the Azure mirror', () => {
  const r = run({ deps: 'sleep 60', install: 'if grep -q azure "$MIRRORS"; then exit 9; fi' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls.map((c) => c.trimEnd()), [DOWNLOAD, INSTALL.trimEnd()]);
  assert.equal(r.mirrors, ARCHIVE);
  assert.deepEqual(r.conf, []);
  assert.match(r.stdout, /::warning::.*without the Azure mirror/);
});

test('a failed download still gets the usual install; with no other mirror the list is kept', () => {
  for (const mirrors of [null, AZURE]) {
    const r = run({ deps: 'exit 100', mirrors });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.calls.length, 2);
    assert.equal(r.mirrors, mirrors);
    assert.match(r.stdout, /::warning::.*trying once more/);
  }
});

test('on macOS only the browser is installed, and apt is left alone', () => {
  const r = run({ system: 'Darwin' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls.map((c) => c.trimEnd()), ['install chromium |']);
  assert.deepEqual(r.sources, ['microsoft-prod.list']);
  assert.equal(run({ system: 'Darwin', install: 'exit 7' }).status, 7);
});

test('a failed install fails the job and leaves apt normal', () => {
  const r = run({ install: 'exit 7' });
  assert.equal(r.status, 7);
  assert.deepEqual(r.conf, []);
});

test('every browser named is passed on; none is a usage error', () => {
  const r = run({ args: ['firefox', 'webkit'] });
  assert.deepEqual(r.calls.map((c) => c.split(' |')[0]), ['install-deps firefox webkit', 'install --with-deps firefox webkit']);
  const none = run({ args: [] });
  assert.equal(none.status, 2);
  assert.deepEqual(none.calls, ['']);
});

test('every workflow installs browsers through this script', () => {
  const dir = new URL('../../.github/workflows/', import.meta.url);
  const text = readdirSync(dir).filter((n) => n.endsWith('.yml')).map((n) => readFileSync(new URL(n, dir), 'utf8')).join('\n');
  assert.doesNotMatch(text, /playwright install/);
  assert.equal(text.match(/^ *- run: bash scripts\/ci\/playwright-install\.sh (chromium|firefox webkit)$/gm)?.length, 7);
});
