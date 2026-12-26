// Made-up facts for the rules, and this machine for reading them. Nothing is changed or started.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, chownSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gather, main, preflight } from './runtime-preflight.mjs';

const good = { platform: 'linux', uids: [900, 900, 900, 900], gids: [900], capabilities: ['0000000000000000'], others: [], interfaces: ['lo'], environment: ['PATH', 'HOME'], writable: { weights: false, runtime: false } };
const found = (over) => preflight({ ...good, ...over }).map((line) => line.split(':')[0]);

test('a separate, powerless account without a network passes', () => assert.deepEqual(found({}), []));

test('each thing that would weaken a run is named', () => {
  for (const [over, name] of [[{ uids: [900, 0, 900, 900] }, 'account'], [{ gids: [900, 0] }, 'groups'], [{ capabilities: ['0', '0000000000000400'] }, 'capabilities'], [{ others: [4242] }, 'processes'], [{ interfaces: ['lo', 'eth0'] }, 'network'],
    [{ environment: ['LD_PRELOAD'] }, 'environment'], [{ environment: ['NODE_OPTIONS'] }, 'environment'], [{ environment: ['OPENSSL_CONF'] }, 'environment'], [{ writable: { weights: true, runtime: false } }, 'weights'], [{ writable: { weights: false, runtime: true } }, 'runtime'], [{ platform: 'darwin' }, 'platform']])
    assert.deepEqual(found(over), [name]);
});

test('what could not be read is a problem', () => {
  for (const [key, name] of [['uids', 'account'], ['gids', 'groups'], ['capabilities', 'capabilities'], ['others', 'processes'], ['interfaces', 'network'], ['environment', 'environment']]) assert.deepEqual(found({ [key]: null }), [name]);
  assert.deepEqual(found({ writable: { weights: null, runtime: null } }), ['weights', 'runtime']);
});

test('the facts are read from this machine', { skip: process.platform !== 'linux' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'preflight-'));
  try {
    const runtime = join(directory, 'server');
    writeFileSync(runtime, '');
    const facts = gather({ weights: directory, runtime, environment: { LD_PRELOAD: 'x' } });
    assert.ok(facts.uids.includes(process.getuid()));
    assert.ok(facts.gids.includes(process.getgid()));
    assert.ok(facts.capabilities.every((set) => /^[0-9a-f]{16}$/.test(set)));
    assert.ok(facts.interfaces.includes('lo') && Array.isArray(facts.others) && !facts.others.includes(process.pid));
    assert.deepEqual(facts.writable, { weights: true, runtime: true });
    assert.deepEqual(gather({ weights: join(directory, 'none'), runtime: join(directory, 'none') }).writable, { weights: null, runtime: null });
  } finally { rmSync(directory, { recursive: true }); }
  assert.equal(main([]), 2);
});

test('a directory further up that the account can write to counts, and a sticky one does not', { skip: process.getuid?.() !== 0 && 'only root can make files of another account' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'preflight-'));
  try {
    const above = join(directory, 'open');
    const runtime = join(above, 'root/bin/server');
    mkdirSync(join(above, 'root/bin'), { recursive: true });
    writeFileSync(runtime, '');
    chmodSync(directory, 0o755);
    const writable = (mode, path = runtime) => {
      chmodSync(above, mode);
      const script = `process.setgroups([65534]);process.setgid(65534);const{gather}=await import(${JSON.stringify(new URL('./runtime-preflight.mjs', import.meta.url).href)});process.setuid(65534);console.log(JSON.stringify(gather({weights:${JSON.stringify(path)},runtime:${JSON.stringify(path)}}).writable))`;
      return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
    };
    assert.deepEqual(writable(0o755), { weights: false, runtime: false });
    assert.deepEqual(writable(0o777), { weights: true, runtime: true });
    assert.deepEqual(writable(0o1777), { weights: false, runtime: false });
    // A link counts as well: root's own is fine, and one that the account can move is not, also behind another link.
    symlinkSync(join(above, 'root'), join(directory, 'current'));
    assert.deepEqual(writable(0o755, join(directory, 'current/bin/server')), { weights: false, runtime: false });
    const own = join(directory, 'own');
    mkdirSync(own);
    chownSync(own, 65534, 65534);
    symlinkSync(join(above, 'root'), join(own, 'current'));
    symlinkSync(join(own, 'current'), join(directory, 'latest'));
    // `..` after a link is the parent of where it leads: here a directory of the account, not the one the path seems to name.
    mkdirSync(join(own, 'deep'));
    mkdirSync(join(own, 'bin'));
    writeFileSync(join(own, 'bin/server'), '');
    symlinkSync(join(own, 'deep'), join(above, 'root/away'));
    symlinkSync('../root/bin', join(above, 'root/near'));
    assert.deepEqual(writable(0o755, `${above}/root/away/../bin/server`), { weights: true, runtime: true });
    assert.deepEqual(writable(0o755, `${above}/root/near/../bin/server`), { weights: false, runtime: false });
    for (const link of [join(own, 'current'), join(directory, 'latest')]) assert.deepEqual(writable(0o755, join(link, 'bin/server')), { weights: true, runtime: true });
  } finally { rmSync(directory, { recursive: true }); }
});
