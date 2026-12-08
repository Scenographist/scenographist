import { openSync, readSync, closeSync, fstatSync } from "node:fs";
/** Private input files are bounded before/while reading; errors never expose data. */
export function boundedText(path: string, limit = 1024 * 1024) {
  const fd = openSync(path, "r");
  try {
    if (!fstatSync(fd).isFile() || fstatSync(fd).size > limit)
      throw new Error("Input exceeds file budget");
    const buffer = Buffer.alloc(limit + 1);
    let used = 0;
    while (used < buffer.length) {
      const n = readSync(fd, buffer, used, buffer.length - used, null);
      if (!n) break;
      used += n;
    }
    if (used > limit) throw new Error("Input exceeds file budget");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      buffer.subarray(0, used),
    );
  } finally {
    closeSync(fd);
  }
}
