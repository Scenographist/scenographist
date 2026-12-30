/** The list of outside companies and secrets matches the code (#1335, #1321). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { OUTPUT, SOURCE, bindings, hosts, problems, readAll, render } from '../inventory/outside-parties.mjs';

const root = new URL('../../', import.meta.url), read = (p) => readFileSync(new URL(p, root), 'utf8');
const record = JSON.parse(read(SOURCE)), code = readAll(root);

test('every host, binding, provider and setting in the code is listed, and nothing else', () => {
  assert.deepEqual(problems(record, code), []);
  assert.equal(read(OUTPUT), render(record), 'stale: run node scripts/inventory/outside-parties.mjs');
});

test('something new in the code is named', () => {
  const extra = (path, source) => problems(record, { ...code, files: [...code.files, { path, source }] });
  assert.deepEqual(extra('worker/services/x.ts', 'fetch(`https://api.new-provider.dev/v1/${id}`)'), [`host api.new-provider.dev is not in ${SOURCE}`]);
  assert.deepEqual(extra('client/public/about.html', '<script src="https://cdn.tracker.io/a.js">'), [`host cdn.tracker.io is not in ${SOURCE}`]);
  assert.deepEqual(extra('worker/test/x.ts', 'fetch("https://api.new-provider.dev")'), []);
  assert.deepEqual(problems(record, { ...code, toml: `${code.toml}\n[[kv_namespaces]]\nbinding = "CACHE"\n` }), [`binding CACHE is not in ${SOURCE}`]);
  assert.deepEqual(problems(record, { ...code, providerSource: code.providerSource.replace('export const providers = {', 'export const providers = {\n  newmesh: {') }), [`provider newmesh is not in ${SOURCE}`]);
  assert.deepEqual(problems(record, { ...code, envSources: [...code.envSources, '  NEW_API_KEY?: string;\n'] }), [`setting NEW_API_KEY is not in ${SOURCE}`]);
});

test('something that is gone from the code is named', () => {
  const files = code.files.map(f => ({ ...f, source: f.source.replaceAll('api.meshy.ai', 'api.example.com') }));
  assert.deepEqual(problems(record, { ...code, files }), ['host api.meshy.ai is listed but the code no longer has it']);
});

test('our own and example addresses are not companies', () => {
  assert.deepEqual([...hosts([{ path: 'worker/x.ts', source: '"https://scenographist.com https://a.example.com http://www.w3.org/2000/svg"' }]).keys()], []);
  assert.deepEqual([...hosts([{ path: 'worker/x.ts', source: '"https://notscenographist.com"' }]).keys()], ['notscenographist.com']);
  assert.deepEqual(bindings('[[d1_databases]]\nbinding = "DB"\n[[unsafe.bindings]]\nname = "RL_AUTH"\n'), ['DB']);
});

test('the record holds names, never a value, and leaves the owner\'s answers open or complete', () => {
  assert.doesNotMatch(read(SOURCE), /sk_(?:live|test)_|whsec_|-----BEGIN|\b[A-Za-z0-9+/_-]{40,}\b/);
  for (const p of record.parties) for (const key of ['name', 'purpose', 'data', 'sentWhen']) assert.ok(p[key]?.trim(), `${p.id} ${key}`);
  for (const s of record.secrets) for (const key of ['purpose', 'rotate', 'ifLeaked']) assert.ok(s[key]?.trim(), `${s.name} ${key}`);
});
