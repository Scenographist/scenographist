/** #363: every R2 write in the Worker is registered in policy/storage-writes.json. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');
const { writes: register } = JSON.parse(read('policy/storage-writes.json'));

/** Writes to a bucket under any name; not Durable Object storage, and not a route definition such as assets.put("/api/…"). */
export function bucketWrites(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
  const puts = [...code.matchAll(/([\w$.!?]+)\s*(?:\.|\?\.)\s*put\s*(?:<[^>]*>)?\(\s*(["'`]\/)?/g)];
  return puts.filter(([, target, route]) => !route && !/(^|\.)storage$/.test(target) && /bucket/i.test(target)).length
    + (code.match(/\.createMultipartUpload\s*\(/g)?.length ?? 0);
}

const sources = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'worker'], { cwd: root, encoding: 'utf8' })
  .split('\n').filter((file) => /\.ts$/.test(file) && !file.startsWith('worker/test/'));

test('the register lists every bucket write in the Worker, and nothing that is gone', () => {
  const found = Object.fromEntries(sources.map((file) => [file, bucketWrites(read(file))]).filter(([, count]) => count));
  const listed = Object.fromEntries(register.map((entry) => [entry.file, entry.writes]));
  assert.equal(register.length, Object.keys(listed).length, 'one entry per file');
  assert.deepEqual(Object.fromEntries(Object.entries(found).sort()), Object.fromEntries(Object.entries(listed).sort()));
});

test('no other object in the Worker takes a put() that the scan would miss', () => {
  const others = new Set();
  for (const file of sources)
    for (const [, target, route] of read(file).matchAll(/([\w$.!?]+)\s*\.\s*put\s*(?:<[^>]*>)?\(\s*(["'`]\/)?/g))
      if (!route && !/bucket/i.test(target) && !/(^|\.)storage$/.test(target)) others.add(`${file}: ${target}`);
  // A sink and a preview store, both passed in by a caller; neither is an R2 binding.
  assert.deepEqual([...others].sort(), ['worker/services/drive-import.ts: input.sink', 'worker/services/speckle-exchange.ts: deps.previews']);
});

test('every way outside bytes come in names its entry, owner, types, check and enforced limit', () => {
  for (const entry of register) {
    assert.ok(['outside', 'app'].includes(entry.source), entry.file);
    if (entry.source === 'app') { assert.ok(entry.what, entry.file); continue; }
    for (const key of ['entry', 'owner', 'types', 'content', 'limit']) assert.ok(entry[key]?.length || typeof entry[key] === 'object', `${entry.file}: ${key}`);
    assert.equal(typeof entry.scanned, 'boolean', entry.file);
    if (typeof entry.limit === 'string') continue;
    const { file, name, bytes } = entry.limit;
    const value = new RegExp(`const ${name} = ([\\d_* ]+);`).exec(read(file))?.[1];
    assert.ok(value, `${name} is not a constant in ${file}`);
    assert.equal(value.replaceAll('_', '').split('*').reduce((product, part) => product * Number(part), 1), bytes, name);
  }
});

test('control: the scan sees a new write, and ignores routes, storage and comments', () => {
  assert.equal(bucketWrites('await env.BUCKET.put(key, body);\nawait bucket\n  .put(key, body)'), 2);
  assert.equal(bucketWrites('await env.BUCKET!.put<unknown>(key, body)'), 1);
  assert.equal(bucketWrites('await env.BUCKET.createMultipartUpload(key)'), 1);
  assert.equal(bucketWrites('assets.put("/api/x", h); this.state.storage.put(K, v); // env.BUCKET.put(key)'), 0);
});
