// Made-up facts for the rules, and this machine for reading them. Nothing is changed or started.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gather, main, preflight } from './runtime-preflight.mjs';

const good = { platform: 'linux', uids: [900, 900, 900, 900], gids: [900], capabilities: ['0000000000000000'], others: [], interfaces: ['lo'], environment: ['PATH', 'HOME'], writable: { weights: false, runtime: false } };
const found = (over) => preflight({ ...good, ...over }).map((line) => line.split(':')[0]);

test('a separate, powerless account without a network passes', () => assert.deepEqual(found({}), []));

test('each thing that would weaken a run is named', () => {
  for (const [over, name] of [[{ uids: [900, 0, 900, 900] }, 'account'], [{ gids: [900, 0] }, 'groups'], [{ capabilities: ['0', '0000000000000400'] }, 'capabilities'], [{ others: [4242] }, 'processes'], [{ interfaces: ['lo', 'eth0'] }, 'network'],
    [{ environment: ['LD_PRELOAD'] }, 'environment'], [{ environment: ['NODE_OPTIONS'] }, 'environment'], [{ writable: { weights: true, runtime: false } }, 'weights'], [{ writable: { weights: false, runtime: true } }, 'runtime'], [{ platform: 'darwin' }, 'platform']])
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
