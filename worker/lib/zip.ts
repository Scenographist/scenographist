/**
 * Store-only ZIP writer that streams (#160). Each entry is written as it is
 * read: a local header with the UTF-8 and data-descriptor flags, the bytes
 * unchanged, then a data descriptor carrying the CRC-32 and sizes, and at the
 * end a central directory with the same values. Sizes are declared up front
 * so the response can carry a Content-Length; an entry whose stream yields a
 * different number of bytes fails the stream rather than write a bad archive.
 * No ZIP64: a package over 4 GiB or 65,535 files is refused by zipSize, as
 * is any entry name that could escape the extraction folder.
 */

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (IEEE 802.3), continued from a previous value. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export interface ZipEntry {
  /** Path inside the archive, forward slashes. */
  name: string;
  /** Exact byte length of the entry. */
  size: number;
  open(): Promise<ReadableStream<Uint8Array> | Uint8Array>;
}
/** An entry whose length is only known once it is read. The archive then has no length to declare. */
export type UnmeasuredEntry = Pick<ZipEntry, "name" | "open"> & { size?: number };

const LOCAL = 30,
  DESCRIPTOR = 16,
  CENTRAL = 46,
  END = 22;
const FLAGS = 0x0808; // bit 3: sizes in the data descriptor; bit 11: UTF-8 names
const MAX = 0xffffffff;

export class ZipTooLargeError extends Error {}
export class ZipEntryNameError extends Error {}

/**
 * Refuse a name an extractor could write outside its folder (zip-slip): an
 * absolute or drive path, a backslash, a NUL or control character, or an
 * empty, `.` or `..` segment.
 */
export function assertSafeEntryName(name: string): void {
  const bad =
    name.length === 0 ||
    name.startsWith("/") ||
    /[\\\x00-\x1f\x7f]/.test(name) ||
    /^[A-Za-z]:/.test(name) ||
    name.split("/").some((s) => s === "" || s === "." || s === "..");
  if (bad) throw new ZipEntryNameError(`Unsafe file name in the package: ${JSON.stringify(name)}`);
}

/** Total archive length for these entries. Throws ZipTooLargeError past ZIP32 limits. */
export function zipSize(entries: Pick<ZipEntry, "name" | "size">[]): number {
  if (entries.length > 0xffff) throw new ZipTooLargeError("Too many files for one ZIP");
  let total = END;
  for (const e of entries) {
    assertSafeEntryName(e.name);
    const n = new TextEncoder().encode(e.name).length;
    if (n > 0xffff) throw new ZipEntryNameError("The encoded ZIP entry name is too long");
    if (!Number.isSafeInteger(e.size) || e.size < 0) throw new ZipTooLargeError(`${e.name} has an invalid declared size`);
    if (e.size > MAX) throw new ZipTooLargeError(`${e.name} is too large for a ZIP`);
    total += LOCAL + n + e.size + DESCRIPTOR + CENTRAL + n;
  }
  if (total > MAX) throw new ZipTooLargeError("The package is too large for one ZIP");
  return total;
}

function dosTime(d: Date) {
  const year = Math.min(Math.max(d.getUTCFullYear(), 1980), 2107);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

function header(size: number, fill: (v: DataView) => void) {
  const b = new Uint8Array(size);
  fill(new DataView(b.buffer));
  return b;
}

interface ZipReadState {
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
  cancelled: boolean;
}

async function* chunks(source: ReadableStream<Uint8Array> | Uint8Array, state: ZipReadState): AsyncGenerator<Uint8Array> {
  if (source instanceof Uint8Array) {
    if (!state.cancelled) yield source;
    return;
  }
  const reader = source.getReader();
  state.reader = reader;
  try {
    if (state.cancelled) return;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value?.byteLength) yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    if (state.reader === reader) state.reader = null;
  }
}

async function* zipChunks(entries: UnmeasuredEntry[], modified: Date, state: ZipReadState): AsyncGenerator<Uint8Array> {
  zipSize(entries.map((e) => ({ name: e.name, size: e.size ?? 0 })));
  const { time, date } = dosTime(modified);
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    if (state.cancelled) return;
    const name = new TextEncoder().encode(entry.name);
    const local = header(LOCAL + name.length, (v) => {
      v.setUint32(0, 0x04034b50, true);
      v.setUint16(4, 20, true); // version needed: 2.0
      v.setUint16(6, FLAGS, true);
      v.setUint16(8, 0, true); // stored
      v.setUint16(10, time, true);
      v.setUint16(12, date, true);
      // CRC and sizes (14..25) are zero here and follow in the data descriptor.
      v.setUint16(26, name.length, true);
    });
    local.set(name, LOCAL);
    yield local;
    if (state.cancelled) return;
    let crc = 0,
      length = 0;
    for await (const chunk of chunks(await entry.open(), state)) {
      crc = crc32(chunk, crc);
      length += chunk.byteLength;
      if (offset + length > MAX) throw new ZipTooLargeError("The package is too large for one ZIP");
      if (entry.size !== undefined && length > entry.size) throw new Error(`${entry.name} exceeds its declared size`);
      yield chunk;
    }
    if (state.cancelled) return;
    if (entry.size !== undefined && length !== entry.size)
      throw new Error(`${entry.name} is ${length} bytes, not the ${entry.size} declared`);
    yield header(DESCRIPTOR, (v) => {
      v.setUint32(0, 0x08074b50, true);
      v.setUint32(4, crc, true);
      v.setUint32(8, length, true);
      v.setUint32(12, length, true);
    });
    const record = header(CENTRAL + name.length, (v) => {
      v.setUint32(0, 0x02014b50, true);
      v.setUint16(4, 20, true); // made by: 2.0, MS-DOS attributes
      v.setUint16(6, 20, true);
      v.setUint16(8, FLAGS, true);
      v.setUint16(10, 0, true);
      v.setUint16(12, time, true);
      v.setUint16(14, date, true);
      v.setUint32(16, crc, true);
      v.setUint32(20, length, true);
      v.setUint32(24, length, true);
      v.setUint16(28, name.length, true);
      // extra, comment, disk start, internal and external attributes: 0
      v.setUint32(42, offset, true);
    });
    record.set(name, CENTRAL);
    central.push(record);
    offset += LOCAL + name.length + length + DESCRIPTOR;
  }
  let size = 0;
  for (const record of central) {
    size += record.byteLength;
    yield record;
  }
  yield header(END, (v) => {
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, central.length, true);
    v.setUint16(10, central.length, true);
    v.setUint32(12, size, true);
    v.setUint32(16, offset, true);
  });
}

/** The archive as a byte stream; entries are opened one at a time, in order. */
export function zipStream(entries: UnmeasuredEntry[], modified = new Date(0)): ReadableStream<Uint8Array> {
  const state: ZipReadState = { reader: null, cancelled: false };
  const it = zipChunks(entries, modified, state);
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await it.next();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      state.cancelled = true;
      // Unblock an in-flight read before returning the async generator.
      await state.reader?.cancel().catch(() => {});
      await it.return(undefined);
    },
  });
}
