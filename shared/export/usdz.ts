/**
 * Reads the members of a USDZ package without unpacking or fetching anything
 * (#560). USDZ is a ZIP whose files are stored uncompressed, unencrypted and
 * aligned to 64 bytes, with the default USD layer first. Every entry's two
 * headers must agree and the entries must fill the file, so nothing in the
 * bytes goes unread.
 */
const MAX_MEMBERS = 256;
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n; });
const crc32 = (bytes: Uint8Array) => { let c = ~0; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };

/** Members in package order; the first is the default layer. Throws with the reason a package is held. */
export function usdzMembers(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), hold = (reason: string): never => { throw new Error(reason); };
  const u16 = (at: number) => view.getUint16(at, true), u32 = (at: number) => view.getUint32(at, true);
  const end = bytes.length - 22;
  if (end < 0 || u32(end) !== 0x06054b50 || u16(end + 20) !== 0) hold("invalid USDZ package");
  const count = u16(end + 10), directory = u32(end + 16);
  if (u32(end + 4) !== 0 || u16(end + 8) !== count || directory + u32(end + 12) !== end) hold("invalid USDZ directory");
  if (!count || count > MAX_MEMBERS) hold("USDZ member count is outside the limit");
  const members = new Map<string, Uint8Array>(), folded = new Set<string>();
  let entry = directory, next = 0;
  for (let i = 0; i < count; i++) {
    if (entry + 46 > end || u32(entry) !== 0x02014b50) hold("invalid USDZ directory");
    const nameLength = u16(entry + 28), after = entry + 46 + nameLength + u16(entry + 30) + u16(entry + 32), local = u32(entry + 42);
    if (after > end || local !== next || local + 30 > directory || u32(local) !== 0x04034b50) hold("USDZ entries do not follow each other");
    const raw = bytes.subarray(entry + 46, entry + 46 + nameLength), name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(raw);
    if (u16(local + 26) !== nameLength || raw.some((b, k) => b !== bytes[local + 30 + k])) hold(`${name}: USDZ headers disagree`);
    // Flags, method, CRC and both sizes. Only the UTF-8 name flag may be set.
    for (const [a, b, size] of [[6, 8, 2], [8, 10, 2], [14, 16, 4], [18, 20, 4], [22, 24, 4]])
      if (size === 2 ? u16(local + a) !== u16(entry + b) : u32(local + a) !== u32(entry + b)) hold(`${name}: USDZ headers disagree`);
    if (u16(entry + 8) & ~0x800) hold(`${name}: encrypted or streamed USDZ member`);
    if (u16(entry + 10) !== 0 || u32(entry + 20) !== u32(entry + 24)) hold(`${name}: compressed USDZ member`);
    const start = local + 30 + nameLength + u16(local + 28), size = u32(entry + 24);
    if (start % 64) hold(`${name}: USDZ member is not aligned to 64 bytes`);
    if (start + size > directory) hold(`${name}: USDZ member is cut short`);
    if (folded.has(name.toLowerCase())) hold(`${name}: ambiguous USDZ member`);
    const data = bytes.subarray(start, start + size);
    if (crc32(data) !== u32(entry + 16)) hold(`${name}: USDZ checksum mismatch`);
    folded.add(name.toLowerCase());
    members.set(name, data);
    next = start + size;
    entry = after;
  }
  if (entry !== end || next !== directory) hold("USDZ package holds bytes outside its entries");
  return members;
}
