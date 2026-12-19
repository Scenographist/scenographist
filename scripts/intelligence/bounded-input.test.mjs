// SCENO-INT-07 (#587): strict input, decompression limits, safe paths, executables.
// Offline and deterministic: fixtures are text, and archives are built byte for byte below.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import {
  BoundedInputError,
  CODES,
  LIMITS,
  decodeUtf8,
  gunzipBounded,
  isExecutable,
  limits,
  parseJson,
  parseJsonl,
  readBounded,
  readZip,
  safePath,
} from './bounded-input.mjs';

const fixture = (name) => new URL(`./fixtures/bounded-input/${name}`, import.meta.url);
const { cases } = JSON.parse(readFileSync(fixture('jsonl-cases.json'), 'utf8'));

const refuses = (fn, code, at) =>
  assert.throws(fn, (e) => {
    assert.ok(e instanceof BoundedInputError, `expected BoundedInputError, got ${e?.name}: ${e?.message}`);
    assert.equal(e.code, code);
    for (const [k, v] of Object.entries(at ?? {})) assert.equal(e.at[k], v, `at.${k}`);
    return true;
  });

// ---------------------------------------------------------------- JSONL fixtures

for (const c of cases) {
  test(`jsonl fixture: ${c.name} → ${c.expect}`, () => {
    const input = c.hex !== undefined ? Buffer.from(c.hex, 'hex') : Buffer.from(c.text, 'utf8');
    if (c.expect === 'ok') {
      const records = parseJsonl(input, { limits: c.limits });
      assert.equal(records.length, c.records);
      // The same bytes parsed as a string agree with JSON.parse when JSON.parse is unambiguous.
      if (c.text) assert.deepEqual(records, c.text.split('\n').filter(Boolean).map((l) => JSON.parse(l)));
    } else refuses(() => parseJsonl(input, { limits: c.limits }), c.expect, c.line === undefined ? undefined : { line: c.line });
  });
}

test('every refusal code a fixture expects is a declared code, and fixtures cover both outcomes', () => {
  const expected = new Set(cases.map((c) => c.expect));
  for (const code of expected) if (code !== 'ok') assert.ok(CODES.includes(code), code);
  assert.ok(cases.filter((c) => c.expect === 'ok').length >= 5);
  assert.ok(cases.filter((c) => c.expect !== 'ok').length >= 20);
});

test('JSON.parse would accept the duplicate-key and __proto__ fixtures that parseJsonl refuses', () => {
  const dup = cases.find((c) => c.name === 'duplicate-key').text;
  assert.equal(JSON.parse(dup).verdict, 'pass'); // the later value silently wins
  refuses(() => parseJsonl(dup), 'duplicate-key');
  const proto = JSON.parse(cases.find((c) => c.name === 'proto-key').text);
  assert.ok(Object.hasOwn(proto, '__proto__'));
});

test('parsed objects never gain a prototype from their keys', () => {
  const [r] = parseJsonl('{"a":{"b":1}}\n');
  assert.equal(Object.getPrototypeOf(r), Object.prototype);
  assert.equal({}.admin, undefined);
});

test('depth: 32 levels parse, 33 are refused, and a 100 000-deep input fails fast without overflowing the stack', () => {
  const nest = (n) => '{"a":'.repeat(n - 1) + '{}' + '}'.repeat(n - 1);
  assert.equal(parseJsonl(nest(LIMITS.depth) + '\n').length, 1);
  refuses(() => parseJsonl(nest(LIMITS.depth + 1) + '\n'), 'too-deep', { line: 1 });
  const started = performance.now();
  refuses(() => parseJson('['.repeat(100_000)), 'too-deep');
  assert.ok(performance.now() - started < 200);
});

test('counts and sizes: lines, line bytes, keys, items and string length each have a refusal', () => {
  const lim = { lines: 3, lineBytes: 64, keys: 4, items: 5, stringChars: 10 };
  refuses(() => parseJsonl('{}\n{}\n{}\n{}\n', { limits: lim }), 'too-many-lines', { line: 4 });
  refuses(() => parseJsonl(`{"a":"${'x'.repeat(70)}"}\n`, { limits: { lineBytes: 64 } }), 'line-too-long', { line: 1 });
  refuses(() => parseJsonl('{"a":1,"b":2,"c":3,"d":4,"e":5}\n', { limits: lim }), 'too-many-keys');
  refuses(() => parseJsonl('{"a":[1,2,3,4,5,6]}\n', { limits: lim }), 'too-many-items');
  refuses(() => parseJsonl('{"a":"01234567890"}\n', { limits: lim }), 'string-too-long');
  refuses(() => parseJsonl('{"0123456789x":1}\n', { limits: lim }), 'string-too-long');
  refuses(() => parseJsonl(Buffer.alloc(65, 0x20), { limits: { streamBytes: 64 } }), 'too-large');
});

test('limits can be tightened but never loosened', () => {
  assert.equal(limits({ depth: 4 }).depth, 4);
  for (const bad of [{ depth: LIMITS.depth + 1 }, { depth: 0 }, { depth: 1.5 }, { depth: '4' }, { unknown: 1 }]) refuses(() => limits(bad), 'bad-limit');
  refuses(() => parseJsonl('{}', { limits: { ratio: 1000 } }), 'bad-limit');
  assert.ok(Object.isFrozen(LIMITS));
});

test('errors carry a code and position but never the refused text', () => {
  const secret = ['gh', 'p_', 'Z'.repeat(36)].join('');
  for (const line of [`{"a":"${secret}",}`, `{"${secret}":1,"${secret}":2}`, `{"a":"${secret}\\u001b"}`]) {
    try {
      parseJsonl(line);
      assert.fail('expected a refusal');
    } catch (e) {
      assert.ok(e instanceof BoundedInputError);
      assert.ok(!e.message.includes(secret) && !JSON.stringify(e.at).includes(secret) && !(e.stack ?? '').includes(secret));
    }
  }
});

test('decodeUtf8 reports the offset of the first invalid byte', () => {
  refuses(() => decodeUtf8(Buffer.from('41 42 e2 28 a1'.replace(/ /g, ''), 'hex')), 'invalid-utf8', { offset: 2 });
  refuses(() => decodeUtf8(Buffer.from('4142f4908080', 'hex')), 'invalid-utf8', { offset: 2 });
  refuses(() => decodeUtf8(Buffer.from('414243e282', 'hex')), 'invalid-utf8', { offset: 3 });
  assert.equal(decodeUtf8(Buffer.from('f09f8ead', 'hex')), '🎭');
});

// ---------------------------------------------------------------- streams

test('readBounded stops at the cap without reading the rest of the source', { timeout: 5000 }, async () => {
  let pulled = 0;
  // Finite (1 MiB in 1 KiB chunks) so that a broken cap fails the assertions below instead of reading forever.
  const source = Readable.from(
    (function* () {
      for (let k = 0; k < 1024; k++) {
        pulled++;
        yield Buffer.alloc(1024, 0x61);
      }
    })(),
  );
  await assert.rejects(readBounded(source, 4096 + 10), (e) => e.code === 'too-large');
  assert.ok(pulled <= 6, `pulled ${pulled} chunks`);
  assert.ok(source.destroyed);
  assert.equal((await readBounded(Readable.from([Buffer.from('ab'), Buffer.from('c')]), 3)).toString(), 'abc');
});

test('readBounded reads web streams and cancels one that runs over', { timeout: 5000 }, async () => {
  let cancelled = false;
  let sent = 0;
  const web = new ReadableStream({
    pull(controller) {
      if (++sent > 64) controller.close();
      else controller.enqueue(new Uint8Array(512));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(readBounded(web, 1000), (e) => e.code === 'too-large');
  assert.ok(cancelled);
  const small = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('{"a":1}\n'));
      c.close();
    },
  });
  assert.deepEqual(parseJsonl(await readBounded(small, 100)), [{ a: 1 }]);
  await assert.rejects(readBounded(small, LIMITS.streamBytes + 1), (e) => e.code === 'bad-limit');
});

// ---------------------------------------------------------------- gzip

test('gunzip: ordinary input passes; a small bomb is refused by ratio, a large output by size, and garbage by format', () => {
  const text = Buffer.from('{"a":1}\n'.repeat(50));
  assert.deepEqual(gunzipBounded(gzipSync(text)), text);
  assert.deepEqual(gunzipBounded(Buffer.concat([gzipSync(Buffer.from('a')), gzipSync(Buffer.from('b'))])).toString(), 'ab');
  const bomb = gzipSync(Buffer.alloc(1024 ** 2));
  assert.ok(bomb.length < 2048);
  refuses(() => gunzipBounded(bomb), 'ratio');
  refuses(() => gunzipBounded(gzipSync(Buffer.from('x'.repeat(5000))), { limits: { gzipBytes: 1000 } }), 'too-large');
  refuses(() => gunzipBounded(Buffer.concat([gzipSync(text), Buffer.from('junk')])), 'gzip-format');
  refuses(() => gunzipBounded(Buffer.from('not gzip')), 'gzip-format');
  // Review on #659: zero padding after the last member, executable output, and an input over the stream cap.
  refuses(() => gunzipBounded(Buffer.concat([gzipSync(text), Buffer.alloc(16)])), 'gzip-format');
  refuses(() => gunzipBounded(Buffer.concat([gzipSync(Buffer.from('a')), gzipSync(Buffer.from('b')), Buffer.alloc(3)])), 'gzip-format');
  refuses(() => gunzipBounded(gzipSync(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]))), 'executable');
  refuses(() => gunzipBounded(gzipSync(Buffer.from('#!/bin/sh\n'))), 'executable');
  refuses(() => gunzipBounded(Buffer.alloc(64), { limits: { streamBytes: 32 } }), 'too-large');
});

// ---------------------------------------------------------------- zip

/**
 * A deterministic zip writer for fixtures: fixed timestamps, entries in the
 * order given. Each entry may override what the central directory declares.
 */
function zip(entries, { comment = '' } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  const records = [];
  for (const e of entries) {
    const name = Buffer.from(e.localName ?? e.name, 'latin1');
    const data = Buffer.from(e.data ?? '');
    const method = e.method ?? 8;
    const packed = method === 8 ? deflateRawSync(data, { level: 9 }) : data;
    const crc = e.crc ?? crc32(data);
    const flags = e.flags ?? 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.localFlags ?? flags, 6);
    local.writeUInt16LE(e.localMethod ?? method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    records.push({ e, name: Buffer.from(e.name, 'latin1'), method, crc, flags, csize: packed.length, usize: data.length, offset });
    let descriptor = Buffer.alloc(0);
    if (e.descriptor) {
      // Flag bit 3: a data descriptor follows the data, with or without its PK\x07\x08 signature.
      const body = Buffer.alloc(12);
      body.writeUInt32LE(crc, 0);
      body.writeUInt32LE(packed.length, 4);
      body.writeUInt32LE(data.length, 8);
      descriptor = e.descriptor === 'signed' ? Buffer.concat([Buffer.from([0x50, 0x4b, 0x07, 0x08]), body]) : body;
    }
    locals.push(local, name, packed, descriptor);
    offset += 30 + name.length + packed.length + descriptor.length;
  }
  for (const r of records) {
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE((3 << 8) | 20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(r.flags, 8);
    c.writeUInt16LE(r.method, 10);
    c.writeUInt16LE(0, 12);
    c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(r.crc, 16);
    c.writeUInt32LE(r.e.csize ?? r.csize, 20);
    c.writeUInt32LE(r.e.usize ?? r.usize, 24);
    c.writeUInt16LE(r.name.length, 28);
    c.writeUInt16LE(0, 30);
    c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34);
    c.writeUInt16LE(0, 36);
    c.writeUInt32LE(((r.e.mode ?? (r.e.name.endsWith('/') ? 0o040755 : 0o100644)) << 16) >>> 0, 38);
    c.writeUInt32LE(r.e.offset ?? r.offset, 42);
    central.push(c, r.name);
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(Buffer.byteLength(comment, 'latin1'), 20);
  return Buffer.concat([...locals, cd, end, Buffer.from(comment, 'latin1')]);
}

const STORED_DIGEST = 'dee5c068cd8aac0dce10079a270d76469bf41465f9221fe2c925020152c34fc7';
const receipt = '{"schema":"example/v1","verdict":"pass"}\n';
const good = () =>
  zip([
    { name: 'receipts/', data: '', method: 0 },
    { name: 'receipts/slot-1.jsonl', data: receipt },
    { name: 'summary.json', data: '{"ok":true}', method: 0 },
  ]);

test('zip: a well-formed artifact reads back sorted, without directories, and byte for byte', () => {
  const files = readZip(good());
  assert.deepEqual(files.map((f) => [f.path, f.size]), [
    ['receipts/slot-1.jsonl', receipt.length],
    ['summary.json', 11],
  ]);
  assert.deepEqual(parseJsonl(files[0].data), [{ schema: 'example/v1', verdict: 'pass' }]);
  // The writer is deterministic: an archive of stored entries (no zlib output) has a fixed digest.
  const stored = zip([{ name: 'receipts/', data: '', method: 0 }, { name: 'receipts/slot-1.jsonl', data: receipt, method: 0 }]);
  assert.equal(createHash('sha256').update(stored).digest('hex'), STORED_DIGEST);
  assert.equal(readZip(zip([{ name: 'a.json', data: '{}' }], { comment: 'built by fixture' })).length, 1);
  // Data descriptors of both sizes (review on #659): the next entry's header must not count as overlap.
  for (const descriptor of ['plain', 'signed']) {
    const files = readZip(zip([{ name: 'a.json', data: '{"a":1}', flags: 8, descriptor }, { name: 'b.json', data: '{"b":2}', flags: 8, descriptor }]));
    assert.deepEqual(files.map((f) => f.data.toString()), ['{"a":1}', '{"b":2}'], descriptor);
  }
});

test('zip: names that escape, hide or collide are refused', () => {
  for (const name of ['../evil.json', '/abs.json', 'a/../../b', 'dir\\win.json', 'C:/x.json', 'a//b', './a', 'space name.json', 'caf\xe9.json', 'a\x00b']) {
    refuses(() => readZip(zip([{ name, data: '{}' }])), 'unsafe-path');
  }
  refuses(() => readZip(zip([{ name: 'a.json', data: '{}' }, { name: 'a.json', data: '{}' }])), 'zip-duplicate', { entry: 2 });
  refuses(() => readZip(zip([{ name: 'Report.json', data: '{}' }, { name: 'report.json', data: '{}' }])), 'zip-duplicate');
  refuses(() => readZip(zip([{ name: 'a', data: 'x' }, { name: 'a/b.json', data: '{}' }])), 'path-collision', { entry: 2 });
  refuses(() => readZip(zip([{ name: `${'d/'.repeat(16)}x.json`, data: '{}' }])), 'unsafe-path');
});

test('zip: symlinks, special files, executables and encryption are refused', () => {
  refuses(() => readZip(zip([{ name: 'link', data: '/etc/passwd', method: 0, mode: 0o120777 }])), 'zip-symlink');
  refuses(() => readZip(zip([{ name: 'fifo', data: '', method: 0, mode: 0o010644 }])), 'zip-symlink');
  refuses(() => readZip(zip([{ name: 'run.sh', data: 'echo hi\n', mode: 0o100755 }])), 'executable');
  refuses(() => readZip(zip([{ name: 'tool', data: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]) }])), 'executable');
  refuses(() => readZip(zip([{ name: 'post.json', data: '#!/bin/sh\nrm -rf ~\n' }])), 'executable');
  refuses(() => readZip(zip([{ name: 'x.wasm', data: Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]) }])), 'executable');
  refuses(() => readZip(zip([{ name: 'a.json', data: '{}', flags: 1 }])), 'zip-encrypted');
  refuses(() => readZip(zip([{ name: 'a.json', data: '{}', method: 12 }])), 'zip-method');
});

test('zip: bombs, lying sizes, bad CRCs and overlapping entries are refused before or while inflating', () => {
  refuses(() => readZip(zip([{ name: 'zeros.json', data: Buffer.alloc(1024 ** 2) }])), 'ratio');
  refuses(() => readZip(zip([{ name: 'big.json', data: 'x'.repeat(2000), method: 0 }]), { limits: { zipEntryBytes: 1000 } }), 'too-large');
  refuses(
    () => readZip(zip([{ name: 'a.json', data: 'a'.repeat(60) }, { name: 'b.json', data: 'b'.repeat(60) }]), { limits: { zipTotalBytes: 100 } }),
    'too-large',
    { entry: 2 },
  );
  // Declares 10 bytes but inflates to far more: inflation stops at the declared size.
  refuses(() => readZip(zip([{ name: 'lie.json', data: 'y'.repeat(500), usize: 10 }])), 'zip-size-mismatch');
  // Declares more than it holds: the inflated length is checked against the declaration.
  refuses(() => readZip(zip([{ name: 'short.json', data: 'y'.repeat(500), usize: 600 }])), 'zip-size-mismatch');
  refuses(() => readZip(zip([{ name: 'crc.json', data: '{"a":1}', crc: 1 }])), 'zip-crc');
  refuses(() => readZip(zip([{ name: 'stored.json', data: '{"a":1}', method: 0, usize: 3 }])), 'zip-size-mismatch');
  // Entry a's data claims to run over entry b's local header (the overlapping-file bomb).
  const plain = zip([{ name: 'a.json', data: '{"a":1}' }, { name: 'b.json', data: '{"b":2}' }]);
  const aSize = plain.readUInt32LE(18);
  const overlapped = zip([{ name: 'a.json', data: '{"a":1}', csize: aSize + 30 + 6 + 4 }, { name: 'b.json', data: '{"b":2}' }]);
  refuses(() => readZip(overlapped), 'zip-overlap', { entry: 2 });
  refuses(() => readZip(zip([{ name: 'a.json', data: '{}' }, { name: 'b.json', data: '{}', offset: 0 }])), 'zip-format');
});

test('zip: structure that does not add up is refused', () => {
  const base = good();
  refuses(() => readZip(Buffer.from('PK not really a zip')), 'zip-format');
  refuses(() => readZip(base.subarray(0, base.length - 5)), 'zip-format');
  refuses(() => readZip(zip([{ name: 'a.json', data: '{}', localName: 'b.json' }])), 'zip-format');
  refuses(() => readZip(zip([{ name: 'a.json', data: '{}', localMethod: 0 }])), 'zip-format');
  const zip64 = Buffer.from(base);
  zip64.writeUInt16LE(0xffff, zip64.length - 12);
  refuses(() => readZip(zip64), 'zip-zip64');
  const many = zip(Array.from({ length: 6 }, (_, k) => ({ name: `f${k}.json`, data: '{}' })));
  refuses(() => readZip(many, { limits: { zipEntries: 5 } }), 'too-many-entries');
  refuses(() => readZip(base, { limits: { streamBytes: 10 } }), 'too-large');
});

// ---------------------------------------------------------------- paths and executables

test('safePath matches the rule of #642 manifest.mjs', () => {
  // The cases of #642's manifest.test.mjs (503c306), so the two copies stay identical.
  for (const bad of ['-rf.json', 'dir/-x', 'CON', 'con.txt', 'receipts/Nul.json', 'aux.tar.gz', 'COM1', 'lpt9.log']) assert.equal(safePath(bad), false, bad);
  for (const ok of ['a-b', 'console.json', 'com10.txt', 'icon.png', 'x.con', 'com0']) assert.ok(safePath(ok), ok);
  for (const ok of ['a', 'receipts/slot-1.json', 'a.b/c@d+e_f-g', `${'s/'.repeat(15)}x`]) assert.ok(safePath(ok), ok);
  for (const bad of ['', '.', '..', 'a/./b', 'a/../b', '/a', 'a/', 'a//b', 'a\\b', 'é', 'x'.repeat(129), `${'s/'.repeat(16)}x`, 'a b', null, 3]) assert.equal(safePath(bad), false, String(bad));
  assert.equal(safePath('x'.repeat(513).replace(/(.{100})/g, '$1/').slice(0, 513)), false);
});

test('isExecutable recognises native binaries, WebAssembly and scripts, not text or JSON', () => {
  for (const hex of ['7f454c46', '4d5a9000', 'cffaedfe', 'cafebabe', '0061736d', '2321']) assert.ok(isExecutable(Buffer.from(hex, 'hex')), hex);
  for (const text of ['{"a":1}', '', '# heading', 'a#!b', ' MZ']) assert.equal(isExecutable(Buffer.from(text)), false, text);
  // Known false positive, documented: a text file that starts with "MZ" or "#!" is refused.
  assert.equal(isExecutable(Buffer.from('MZ plain text')), true);
});
