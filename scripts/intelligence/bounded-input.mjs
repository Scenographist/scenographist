// Bounded, strict input for intelligence evidence (SCENO-INT-07, #587).
//
// Every byte that reaches the intelligence tooling from a CI artifact, a log
// or another session passes through here first. The output is plain JSON
// values or file bytes that stayed inside fixed limits. Schema checks (#583)
// run on that output, and redaction (redact.mjs) runs before anything is
// persisted.
//
// Rules, each with a closed error code (docs/intelligence/bounded-input.md):
//   - reads stop at a byte cap, without buffering past it;
//   - text is UTF-8 without a BOM, and every string is well formed;
//   - JSONL is one JSON object per LF-terminated line, with no CR and no blank lines;
//   - JSON refuses duplicate keys, __proto__/constructor/prototype keys,
//     integers outside the safe range, depth, key, item and string-length
//     overruns, and C0/C1 controls (except tab and LF), ANSI escapes and
//     bidirectional overrides inside strings;
//   - gzip and zip output is capped in total and as a ratio of the input;
//   - zip refuses encryption, zip64, methods other than stored or deflate,
//     symlinks, executables, duplicate or case-folded names, overlapping
//     entries, and any size or CRC that does not match;
//   - paths are "/"-separated plain segments (the rule of safePath in #642).
//
// Errors carry a code and a position, never the input text, so a secret in a
// refused input cannot leak through an error message.
//
// Callers may tighten a limit but never loosen it: limits() refuses any value
// above the default.

import { crc32, gunzipSync, inflateRawSync } from 'node:zlib';

export const SCHEMA = 'sceno.intelligence.bounded-input/v1';

export const LIMITS = Object.freeze({
  streamBytes: 64 * 1024 ** 2,
  lineBytes: 1024 ** 2,
  lines: 100_000,
  depth: 32,
  keys: 1_000,
  items: 100_000,
  stringChars: 256 * 1024,
  path: 512,
  segments: 16,
  gzipBytes: 256 * 1024 ** 2,
  ratio: 100,
  zipEntries: 10_000,
  zipEntryBytes: 256 * 1024 ** 2,
  zipTotalBytes: 1024 ** 3,
});

export const CODES = Object.freeze([
  'bad-limit',
  'too-large',
  'line-too-long',
  'too-many-lines',
  'invalid-utf8',
  'bom',
  'lone-surrogate',
  'cr-line-ending',
  'blank-line',
  'json-syntax',
  'not-object',
  'duplicate-key',
  'forbidden-key',
  'too-deep',
  'too-many-keys',
  'too-many-items',
  'string-too-long',
  'unsafe-number',
  'control-character',
  'gzip-format',
  'ratio',
  'zip-format',
  'zip-encrypted',
  'zip-method',
  'zip-zip64',
  'zip-symlink',
  'zip-duplicate',
  'zip-overlap',
  'zip-size-mismatch',
  'zip-crc',
  'too-many-entries',
  'unsafe-path',
  'path-collision',
  'executable',
]);

export class BoundedInputError extends Error {
  /** @param {string} code one of CODES @param {object} [at] position only: { line, column, entry, offset } */
  constructor(code, at = {}) {
    if (!CODES.includes(code)) throw new TypeError(`unknown bounded-input code ${code}`);
    const where = Object.entries(at).map(([k, v]) => `${k} ${v}`).join(', ');
    super(where ? `${code} (${where})` : code);
    this.name = 'BoundedInputError';
    this.code = code;
    this.at = Object.freeze({ ...at });
  }
}

const fail = (code, at) => {
  throw new BoundedInputError(code, at);
};

/** Defaults with some limits tightened. A value that is not a positive safe integer, or that is above the default, is refused. */
export function limits(overrides = {}) {
  const out = { ...LIMITS };
  for (const [k, v] of Object.entries(overrides ?? {})) {
    if (!(k in LIMITS) || !Number.isSafeInteger(v) || v < 1 || v > LIMITS[k]) fail('bad-limit', { limit: k });
    out[k] = v;
  }
  return Object.freeze(out);
}

// ---------------------------------------------------------------- streams

/**
 * Reads a Node Readable, a web ReadableStream or any async iterable of byte
 * chunks into one Buffer, and stops as soon as the total would pass maxBytes.
 * The source is destroyed or cancelled on refusal.
 */
export async function readBounded(source, maxBytes = LIMITS.streamBytes) {
  const max = limits({ streamBytes: maxBytes }).streamBytes;
  const chunks = [];
  let total = 0;
  const iterable = typeof source?.getReader === 'function' && !source[Symbol.asyncIterator] ? webIterable(source) : source;
  try {
    for await (const chunk of iterable) {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk.buffer ?? chunk, chunk.byteOffset ?? 0, chunk.byteLength ?? chunk.length);
      total += bytes.length;
      if (total > max) fail('too-large', { offset: max });
      chunks.push(bytes);
    }
  } catch (error) {
    if (typeof source?.destroy === 'function') source.destroy();
    else if (typeof source?.cancel === 'function') await source.cancel().catch(() => {});
    throw error;
  }
  return Buffer.concat(chunks, total);
}

async function* webIterable(stream) {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

// ---------------------------------------------------------------- text

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Strict UTF-8: no BOM, no invalid sequence, no overlong form or surrogate code point. */
export function decodeUtf8(bytes, opts = {}) {
  const lim = limits(opts.limits);
  const buf = toBuffer(bytes);
  if (buf.length > lim.streamBytes) fail('too-large', { offset: lim.streamBytes });
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) fail('bom', { offset: 0 });
  try {
    return decoder.decode(buf);
  } catch {
    fail('invalid-utf8', { offset: firstInvalidUtf8(buf) });
  }
}

function toBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes);
  throw new TypeError('expected bytes (Buffer, Uint8Array or ArrayBuffer)');
}

/** Offset of the first byte that starts an invalid UTF-8 sequence (RFC 3629: no overlong forms, no surrogates, nothing above U+10FFFF). */
function firstInvalidUtf8(b) {
  for (let i = 0; i < b.length; ) {
    const c = b[i];
    if (c < 0x80) {
      i++;
      continue;
    }
    let n;
    let lo = 0x80;
    let hi = 0xbf;
    if (c >= 0xc2 && c <= 0xdf) n = 1;
    else if (c >= 0xe0 && c <= 0xef) {
      n = 2;
      if (c === 0xe0) lo = 0xa0;
      if (c === 0xed) hi = 0x9f;
    } else if (c >= 0xf0 && c <= 0xf4) {
      n = 3;
      if (c === 0xf0) lo = 0x90;
      if (c === 0xf4) hi = 0x8f;
    } else return i;
    if (i + n >= b.length) return i; // truncated at the end
    if (b[i + 1] < lo || b[i + 1] > hi) return i;
    for (let k = 2; k <= n; k++) if ((b[i + k] & 0xc0) !== 0x80) return i;
    i += n + 1;
  }
  return b.length;
}

// Tab and LF are allowed inside strings. Everything else below U+0020, DEL,
// C1 controls, the bidirectional embedding, override and isolate marks, the
// line and paragraph separators U+2028/U+2029, zero-width space U+200B and
// U+FEFF are not. Zero-width (non-)joiners U+200C/U+200D are allowed: emoji
// sequences and several scripts need them.
const FORBIDDEN_CHAR = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Checks one already-decoded string value. Exported for callers that build records outside JSON. */
export function checkString(s, at = {}, opts = {}) {
  const lim = opts.lim ?? limits(opts.limits);
  if (s.length > lim.stringChars) fail('string-too-long', at);
  if (!s.isWellFormed()) fail('lone-surrogate', at);
  const m = FORBIDDEN_CHAR.exec(s);
  if (m) fail('control-character', { ...at, column: (at.column ?? 0) + m.index });
  return s;
}

/** Writes each character that checkString() refuses as visible text: U+200F becomes the six characters `\\u200f`. */
export const escapeForbidden = (s) =>
  s.replace(new RegExp(FORBIDDEN_CHAR, 'g'), (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// ---------------------------------------------------------------- JSON

/**
 * Parses one JSON text with the limits above. Unlike JSON.parse it refuses
 * duplicate keys (JSON.parse keeps the last one silently) and keys that would
 * reach an object's prototype.
 */
export function parseJson(text, opts = {}) {
  const lim = opts.lim ?? limits(opts.limits);
  const line = opts.line;
  let i = 0;
  const pos = () => (line === undefined ? { column: i + 1 } : { line, column: i + 1 });
  const ws = () => {
    while (i < text.length) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a) i++;
      else if (c === 0x0d) fail('cr-line-ending', pos());
      else break;
    }
  };
  const value = (depth) => {
    if (depth > lim.depth) fail('too-deep', pos());
    ws();
    const c = text[i];
    if (c === '{') return object(depth);
    if (c === '[') return array(depth);
    if (c === '"') return string();
    if (c === 't') return literal('true', true);
    if (c === 'f') return literal('false', false);
    if (c === 'n') return literal('null', null);
    if (c === '-' || (c >= '0' && c <= '9')) return number();
    return fail('json-syntax', pos());
  };
  const literal = (word, v) => {
    if (text.startsWith(word, i)) {
      i += word.length;
      return v;
    }
    return fail('json-syntax', pos());
  };
  const object = (depth) => {
    i++;
    const out = {};
    const seen = new Set();
    ws();
    if (text[i] === '}') {
      i++;
      return out;
    }
    for (;;) {
      ws();
      if (text[i] !== '"') fail('json-syntax', pos());
      const at = pos();
      const key = string();
      if (FORBIDDEN_KEYS.has(key)) fail('forbidden-key', at);
      if (seen.has(key)) fail('duplicate-key', at);
      seen.add(key);
      if (seen.size > lim.keys) fail('too-many-keys', at);
      ws();
      if (text[i] !== ':') fail('json-syntax', pos());
      i++;
      Object.defineProperty(out, key, { value: value(depth + 1), enumerable: true, writable: true, configurable: true });
      ws();
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === '}') {
        i++;
        return out;
      }
      fail('json-syntax', pos());
    }
  };
  const array = (depth) => {
    i++;
    const out = [];
    ws();
    if (text[i] === ']') {
      i++;
      return out;
    }
    for (;;) {
      out.push(value(depth + 1));
      if (out.length > lim.items) fail('too-many-items', pos());
      ws();
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === ']') {
        i++;
        return out;
      }
      fail('json-syntax', pos());
    }
  };
  const string = () => {
    const start = pos();
    i++;
    let out = '';
    let run = i;
    for (;;) {
      if (i >= text.length) fail('json-syntax', pos());
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        out += text.slice(run, i);
        i++;
        break;
      }
      if (c < 0x20) fail('control-character', pos());
      if (c === 0x5c) {
        out += text.slice(run, i);
        const e = text[i + 1];
        const simple = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }[e];
        if (simple !== undefined) {
          out += simple;
          i += 2;
        } else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
          out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
          i += 6;
        } else fail('json-syntax', pos());
        run = i;
      } else i++;
      if (out.length + (i - run) > lim.stringChars) fail('string-too-long', start);
    }
    return checkString(out, start, { lim });
  };
  const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
  const number = () => {
    const at = pos();
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(text);
    if (!m) fail('json-syntax', at);
    i += m[0].length;
    const n = Number(m[0]);
    if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n))) fail('unsafe-number', at);
    return n === 0 ? 0 : n; // -0 becomes 0
  };
  const result = value(1);
  ws();
  if (i !== text.length) fail('json-syntax', pos());
  return result;
}

/**
 * JSONL: bytes or text in, an array of objects out. Each line is one JSON
 * object; lines end with LF; a final LF is optional; empty input is no records.
 */
export function parseJsonl(input, opts = {}) {
  const lim = limits(opts.limits);
  const text = typeof input === 'string' ? input : decodeUtf8(input, { limits: opts.limits });
  if (typeof input === 'string') {
    if (text.charCodeAt(0) === 0xfeff) fail('bom', { line: 1 });
    if (!text.isWellFormed()) fail('lone-surrogate', {});
    if (Buffer.byteLength(text, 'utf8') > lim.streamBytes) fail('too-large', { offset: lim.streamBytes });
  }
  if (text === '') return [];
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  const lines = body.split('\n');
  if (lines.length > lim.lines) fail('too-many-lines', { line: lim.lines + 1 });
  return lines.map((raw, n) => {
    const line = n + 1;
    if (Buffer.byteLength(raw, 'utf8') > lim.lineBytes) fail('line-too-long', { line });
    if (raw.trim() === '') fail('blank-line', { line });
    const record = parseJson(raw, { lim, line });
    if (record === null || typeof record !== 'object' || Array.isArray(record)) fail('not-object', { line });
    return record;
  });
}

// ---------------------------------------------------------------- paths

// No "." or "..", no leading "-" (a CLI would read it as an option), no
// Windows reserved device name before the first "." (CON, PRN, AUX, NUL,
// COM1-9, LPT1-9, any case). Shared by ZIP and manifest readers.
const SEGMENT = /^(?!\.{1,2}$)(?!-)(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))[A-Za-z0-9._@+-]{1,128}$/i;

export const safePathSegment = (segment) => SEGMENT.test(segment);

/** Checks a repository-relative path using the shared manifest and ZIP rules. */
export function safePath(path, opts = {}) {
  const lim = opts.lim ?? limits(opts.limits);
  if (typeof path !== 'string' || !path || path.length > lim.path) return false;
  const segments = path.split('/');
  return segments.length <= lim.segments && segments.every(safePathSegment);
}

// ---------------------------------------------------------------- executables

const MAGIC = [
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0x4d, 0x5a], // PE / DOS "MZ"
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O 32
  [0xfe, 0xed, 0xfa, 0xcf], // Mach-O 64
  [0xce, 0xfa, 0xed, 0xfe], // Mach-O 32, little-endian
  [0xcf, 0xfa, 0xed, 0xfe], // Mach-O 64, little-endian
  [0xca, 0xfe, 0xba, 0xbe], // Mach-O universal (also Java class)
  [0x00, 0x61, 0x73, 0x6d], // WebAssembly
  [0x23, 0x21], // "#!" script
];

/** True when bytes start like a native binary, WebAssembly module or interpreter script. */
export function isExecutable(bytes) {
  const buf = toBuffer(bytes);
  return MAGIC.some((m) => m.length <= buf.length && m.every((b, k) => buf[k] === b));
}

// ---------------------------------------------------------------- gzip

/**
 * Gunzip with an output cap: the smaller of gzipBytes and ratio × input.
 * Concatenated members are read. Any input zlib did not consume (trailing
 * text or zero padding) is refused, and so is output that isExecutable.
 */
export function gunzipBounded(bytes, opts = {}) {
  const lim = limits(opts.limits);
  const buf = toBuffer(bytes);
  if (buf.length > lim.streamBytes) fail('too-large', { offset: lim.streamBytes });
  const byRatio = Math.max(1, buf.length) * lim.ratio;
  const cap = Math.min(lim.gzipBytes, byRatio);
  let result;
  try {
    result = gunzipSync(buf, { maxOutputLength: cap, info: true });
  } catch (error) {
    if (error?.code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError) fail(cap === byRatio && byRatio < lim.gzipBytes ? 'ratio' : 'too-large', { offset: cap });
    fail('gzip-format', {});
  }
  // zlib stops quietly at zero padding after the last member; bytesWritten is the input it consumed.
  if (result.engine.bytesWritten !== buf.length) fail('gzip-format', { offset: result.engine.bytesWritten });
  if (isExecutable(result.buffer)) fail('executable', { offset: 0 });
  return result.buffer;
}

// ---------------------------------------------------------------- zip

const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;
const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;

/**
 * Reads a whole zip archive held in memory (GitHub artifact downloads are
 * zips) and returns its files as [{ path, size, crc32, data }], sorted by path.
 * Directory entries are checked and dropped. Nothing is written to disk.
 */
export function readZip(bytes, opts = {}) {
  const lim = limits(opts.limits);
  const buf = toBuffer(bytes);
  if (buf.length > lim.streamBytes) fail('too-large', { offset: lim.streamBytes });
  // End of central directory: 22 bytes plus a comment of at most 65535.
  let eocd = -1;
  for (let p = buf.length - 22; p >= Math.max(0, buf.length - 22 - 0xffff); p--) {
    if (buf.readUInt32LE(p) === EOCD && p + 22 + buf.readUInt16LE(p + 20) === buf.length) {
      eocd = p;
      break;
    }
  }
  if (eocd < 0) fail('zip-format', { offset: buf.length });
  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const onDisk = buf.readUInt16LE(eocd + 8);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) fail('zip-zip64', { offset: eocd });
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === 0x07064b50) fail('zip-zip64', { offset: eocd - 20 });
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) fail('zip-format', { offset: eocd });
  if (count > lim.zipEntries) fail('too-many-entries', { entry: lim.zipEntries + 1 });
  if (cdOffset + cdSize !== eocd) fail('zip-format', { offset: cdOffset });

  const entries = [];
  let p = cdOffset;
  let declaredTotal = 0;
  for (let n = 1; n <= count; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== CEN) fail('zip-format', { entry: n, offset: p });
    const madeBy = buf.readUInt16LE(p + 4);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const diskStart = buf.readUInt16LE(p + 34);
    const external = buf.readUInt32LE(p + 38);
    const local = buf.readUInt32LE(p + 42);
    const end = p + 46 + nameLen + extraLen + commentLen;
    if (end > eocd || diskStart !== 0) fail('zip-format', { entry: n, offset: p });
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) fail('zip-zip64', { entry: n });
    if (flags & 0x0001 || flags & 0x0040) fail('zip-encrypted', { entry: n });
    if (method !== 0 && method !== 8) fail('zip-method', { entry: n });
    const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
    const raw = nameBytes.toString('latin1');
    const isDir = raw.endsWith('/');
    const path = isDir ? raw.slice(0, -1) : raw;
    // safePath allows only ASCII, so a latin1 read cannot hide a UTF-8 name.
    if (!safePath(path, { lim })) fail('unsafe-path', { entry: n });
    const host = madeBy >> 8;
    const mode = host === 3 ? external >>> 16 : 0;
    const type = mode & S_IFMT;
    // Symlinks, devices, FIFOs and sockets: anything but a plain file or directory.
    if (type && type !== S_IFREG && type !== S_IFDIR) fail('zip-symlink', { entry: n });
    if ((type === S_IFDIR) !== isDir && type !== 0) fail('zip-format', { entry: n });
    if (!isDir && mode & 0o111) fail('executable', { entry: n });
    if (isDir && (usize !== 0 || csize !== 0)) fail('zip-format', { entry: n });
    if (usize > lim.zipEntryBytes) fail('too-large', { entry: n });
    if (usize > 0 && (csize === 0 || usize / csize > lim.ratio)) fail('ratio', { entry: n });
    if (method === 0 && csize !== usize) fail('zip-size-mismatch', { entry: n });
    declaredTotal += usize;
    if (declaredTotal > lim.zipTotalBytes) fail('too-large', { entry: n });
    entries.push({ n, path, isDir, flags, method, crc, csize, usize, local, nameBytes });
    p = end;
  }
  if (p !== eocd) fail('zip-format', { offset: p });

  // Names: no exact or case-folded duplicates, and no file that is also a directory prefix.
  const folded = new Map();
  for (const e of entries) {
    const key = e.path.toLowerCase();
    if (folded.has(key)) fail('zip-duplicate', { entry: e.n });
    folded.set(key, e);
  }
  for (const e of entries) {
    const parts = e.path.toLowerCase().split('/');
    for (let k = 1; k < parts.length; k++) {
      const parent = folded.get(parts.slice(0, k).join('/'));
      if (parent && !parent.isDir) fail('path-collision', { entry: e.n });
    }
  }

  // Local headers: each must match its central record, and entry data may not overlap another entry or the central directory.
  const byOffset = [...entries].sort((a, b) => a.local - b.local);
  const spans = byOffset.map((e) => {
    if (e.local + 30 > cdOffset || buf.readUInt32LE(e.local) !== LOC) fail('zip-format', { entry: e.n });
    const lflags = buf.readUInt16LE(e.local + 6);
    const lmethod = buf.readUInt16LE(e.local + 8);
    const lnameLen = buf.readUInt16LE(e.local + 26);
    const lextraLen = buf.readUInt16LE(e.local + 28);
    if (lmethod !== e.method || (lflags & 0x0001) !== (e.flags & 0x0001)) fail('zip-format', { entry: e.n });
    if (!buf.subarray(e.local + 30, e.local + 30 + lnameLen).equals(e.nameBytes)) fail('zip-format', { entry: e.n });
    const start = e.local + 30 + lnameLen + lextraLen;
    // A data descriptor (flag bit 3) follows the data: 12 bytes, or 16 with its optional PK\x07\x08 signature.
    const stop = start + e.csize;
    const tail = e.flags & 0x0008 ? (stop + 4 <= buf.length && buf.readUInt32LE(stop) === 0x08074b50 ? 16 : 12) : 0;
    if (stop + tail > cdOffset) fail('zip-format', { entry: e.n });
    return { e, start, stop: stop + tail };
  });
  for (let k = 1; k < spans.length; k++) {
    if (spans[k].e.local < spans[k - 1].stop) fail('zip-overlap', { entry: spans[k].e.n });
  }

  const files = [];
  for (const { e, start } of spans) {
    if (e.isDir) continue;
    const packed = buf.subarray(start, start + e.csize);
    let data;
    if (e.method === 0) data = Buffer.from(packed);
    else {
      try {
        data = inflateRawSync(packed, { maxOutputLength: Math.max(1, e.usize) });
      } catch (error) {
        if (error?.code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError) fail('zip-size-mismatch', { entry: e.n });
        fail('zip-format', { entry: e.n });
      }
    }
    if (data.length !== e.usize) fail('zip-size-mismatch', { entry: e.n });
    if (crc32(data) !== e.crc) fail('zip-crc', { entry: e.n });
    if (isExecutable(data)) fail('executable', { entry: e.n });
    files.push({ path: e.path, size: data.length, crc32: e.crc, data });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
