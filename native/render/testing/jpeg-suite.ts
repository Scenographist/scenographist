/** #445: JPEG textures. The expected texels come from libjpeg-turbo, not from the decoder under test. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decodeTextureJpeg } from '../jpeg';

interface Fixtures { files: Record<string, { width: number; height: number; jpeg: string; rgb: string }>; other: Record<'turned' | 'upright' | 'cmyk', string> }
const { files, other } = JSON.parse(readFileSync(new URL('./jpeg-fixtures.json', import.meta.url), 'utf8')) as Fixtures;
const bytes = (b64: string) => Buffer.from(b64, 'base64'), first = bytes(files['baseline 4:2:0 with restarts'].jpeg);
/** The file with `change` made at its first marker of this kind. The marker stands at `at`. */
const edited = (marker: number, change: (b: Buffer, at: number) => void, from = first) => { const b = Buffer.from(from), at = b.indexOf(Buffer.from([0xff, marker])); assert.ok(at > 0); change(b, at); return b; };

test('JPEG textures decode to what an independent decoder gives', () => {
  assert.equal(Object.keys(files).length, 11);
  for (const [name, f] of Object.entries(files)) {
    const { width, height, rgb } = decodeTextureJpeg(bytes(f.jpeg)), want = bytes(f.rgb);
    assert.deepEqual([width, height, rgb.length], [f.width, f.height, want.length], name);
    const off = Array.from(rgb, (v, i) => Math.abs(v - want[i]));
    // Two decoders may round differently at each step; 4 of 255 is the most seen over 333 files.
    assert.ok(Math.max(...off) <= 4, `${name}: off by ${Math.max(...off)}`);
    assert.ok(off.reduce((a, b) => a + b, 0) / off.length < 0.6, name);
    assert.deepEqual(decodeTextureJpeg(bytes(f.jpeg)).rgb, rgb);
  }
});

test('a JPEG that is cut short is refused wherever it ends', () => {
  for (const name of ['baseline 4:2:0 with restarts', 'progressive 4:2:0']) {
    const whole = bytes(files[name].jpeg);
    for (let end = 0; end < whole.length; end++) assert.throws(() => decodeTextureJpeg(whole.subarray(0, end)), /JPEG/, `${name}, ${end} of ${whole.length}`);
  }
  // The end mark is there, and part of the picture is not.
  for (const cut of [20, 60]) assert.throws(() => decodeTextureJpeg(Buffer.concat([first.subarray(0, -cut), Buffer.from([0xff, 0xd9])])), /cut short|damaged/);
});

test('a JPEG that is not read faithfully is refused, with the reason', () => {
  assert.throws(() => decodeTextureJpeg(bytes(other.turned)), /stored turned/);
  assert.equal(decodeTextureJpeg(bytes(other.upright)).width, 19);
  assert.throws(() => decodeTextureJpeg(bytes(other.cmyk)), /grey and three-colour/);
  assert.throws(() => decodeTextureJpeg(edited(0xc0, (b, at) => { b[at + 1] = 0xc9; })), /coding is not read/);
  assert.throws(() => decodeTextureJpeg(edited(0xc0, (b, at) => { b[at + 4] = 12; })), /8-bit/);
  assert.throws(() => decodeTextureJpeg(edited(0xc0, (b, at) => { b.writeUInt16BE(4097, at + 7); })), /render budget/);
  assert.throws(() => decodeTextureJpeg(edited(0xc0, (b, at) => { b.writeUInt16BE(0, at + 5); })), /render budget/);
  assert.throws(() => decodeTextureJpeg(edited(0xc0, (b, at) => { b[at + 11] = 0x32; b[at + 14] = 0x21; })), /sampling is not read/);
  assert.throws(() => decodeTextureJpeg(edited(0xd0, (b, at) => { b[at + 1] = 0xd3; })), /damaged/, 'a restart mark out of turn');
  assert.throws(() => decodeTextureJpeg(Buffer.from('not a picture')), /Not a JPEG/);
});

test('a JPEG with endless scans is refused', () => {
  const whole = bytes(files['progressive 4:2:0'].jpeg), marks = [];
  for (let i = 0; i < whole.length - 1; i++) if (whole[i] === 0xff && whole[i + 1] === 0xda) marks.push(i);
  const scan = whole.subarray(marks[0], whole.indexOf(Buffer.from([0xff, 0xc4]), marks[0])), body = [whole.subarray(0, marks[0]), ...Array.from({ length: 65 }, () => scan), Buffer.from([0xff, 0xd9])];
  assert.throws(() => decodeTextureJpeg(Buffer.concat(body)), /too many scans/);
});
