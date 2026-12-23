import { ApiError } from "./errors";

/** Validate bounded headers while streaming. This is a transport check, not a
 * complete glTF/PLY decoder or a claim of measured scene geometry. */
function hostAssetStream(extension: string, length: number) {
  const limit = extension === "glb" ? 1024 * 1024 + 20 : 64 * 1024;
  const headerBuffer = new Uint8Array(limit);
  let headerLength = 0,
    plyScan = 0;
  let prefix = new Uint8Array(),
    seen = 0,
    checked = false;
  let document: Record<string, any> | undefined;
  let cursor = 0,
    remaining = 0,
    headerUsed = 0,
    chunks = 0,
    binaryLength: number | undefined;
  const chunkHeader = new Uint8Array(8);
  let plyHeaderBytes = 0,
    plyMinimum = 0,
    ascii = false,
    vertexCount = 0,
    columns = 0,
    rows = 0,
    pending = "";
  const bad = () => {
    throw new ApiError(400, `Malformed ${extension.toUpperCase()} upload`);
  };
  function plyReady() {
    if (prefix.length < 4) return false;
    if (
      prefix[0] !== 112 ||
      prefix[1] !== 108 ||
      prefix[2] !== 121 ||
      (prefix[3] !== 10 && prefix[3] !== 13)
    )
      bad();
    if (prefix[3] === 13) {
      if (prefix.length < 5) return false;
      if (prefix[4] !== 10) bad();
    }
    const marker = "end_header";
    for (; plyScan < prefix.length; plyScan++)
      if (prefix[plyScan] === 10) {
        const end = plyScan - (prefix[plyScan - 1] === 13 ? 1 : 0),
          start = end - marker.length;
        if (
          start > 0 &&
          prefix[start - 1] === 10 &&
          Array.from(marker).every(
            (value, i) => prefix[start + i] === value.charCodeAt(0),
          )
        )
          return true;
      }
    return false;
  }
  function check(final = false) {
    if (checked) return;
    if (extension === "glb") {
      if (prefix.length < 20) {
        if (final) bad();
        return;
      }
      const view = new DataView(
        prefix.buffer,
        prefix.byteOffset,
        prefix.byteLength,
      );
      const jsonBytes = view.getUint32(12, true);
      if (
        view.getUint32(0, true) !== 0x46546c67 ||
        view.getUint32(4, true) !== 2 ||
        view.getUint32(8, true) !== length ||
        view.getUint32(16, true) !== 0x4e4f534a ||
        jsonBytes > limit - 20 ||
        jsonBytes + 20 > length
      )
        bad();
      if (prefix.length < jsonBytes + 20) {
        if (final) bad();
        return;
      }
      try {
        const doc = JSON.parse(
          new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
            prefix.subarray(20, 20 + jsonBytes),
          ),
        );
        if (
          doc.asset?.version !== "2.0" ||
          !Array.isArray(doc.meshes) ||
          !doc.meshes.length
        )
          bad();
        for (const resources of [doc.buffers ?? [], doc.images ?? []]) {
          if (!Array.isArray(resources)) bad();
          for (const resource of resources)
            if (
              !resource ||
              (resource.uri !== undefined &&
                (typeof resource.uri !== "string" ||
                  !resource.uri.startsWith("data:")))
            )
              bad();
        }
        document = doc;
      } catch {
        bad();
      }
    } else {
      const raw = new TextDecoder("latin1").decode(prefix);
      const text = raw.replace(/\r\n/g, "\n");
      if (!text.startsWith("ply\n")) bad();
      if (!text.includes("\nend_header\n")) {
        if (final || prefix.length >= limit) bad();
        return;
      }
      const header = text.split("\nend_header\n")[0];
      if (
        !/^format (ascii|binary_little_endian|binary_big_endian) 1\.0$/m.test(
          header,
        ) ||
        !/^element vertex [1-9]\d*$/m.test(header) ||
        !["x", "y", "z"].every((axis) =>
          new RegExp(
            `^property (float|double|float32|float64) ${axis}$`,
            "m",
          ).test(header),
        )
      )
        bad();
      const end = /\r?\nend_header\r?\n/.exec(raw);
      if (!end) bad();
      plyHeaderBytes = end!.index + end![0].length;
      vertexCount = Number(/^element vertex (\d+)$/m.exec(header)![1]);
      if (!Number.isSafeInteger(vertexCount)) bad();
      ascii = header.includes("format ascii 1.0");
      const sizes: Record<string, number> = {
        char: 1,
        uchar: 1,
        int8: 1,
        uint8: 1,
        short: 2,
        ushort: 2,
        int16: 2,
        uint16: 2,
        int: 4,
        uint: 4,
        int32: 4,
        uint32: 4,
        float: 4,
        float32: 4,
        double: 8,
        float64: 8,
      };
      const vertex =
        header.split(/^element vertex \d+$/m)[1]?.split(/^element /m)[0] ?? "";
      let stride = 0;
      for (const line of vertex.split("\n"))
        if (line.startsWith("property ")) {
          const type = line.split(/\s+/)[1];
          if (!sizes[type]) bad();
          stride += sizes[type];
          columns++;
        }
      plyMinimum = plyHeaderBytes + vertexCount * (ascii ? 6 : stride);
      if (!stride || plyMinimum > length) bad();
    }
    checked = true;
  }
  function scanGlb(chunk: Uint8Array) {
    let at = 0;
    while (at < chunk.length) {
      if (cursor < 12) {
        const n = Math.min(12 - cursor, chunk.length - at);
        cursor += n;
        at += n;
        continue;
      }
      if (remaining) {
        const n = Math.min(remaining, chunk.length - at);
        remaining -= n;
        cursor += n;
        at += n;
        continue;
      }
      const n = Math.min(8 - headerUsed, chunk.length - at);
      chunkHeader.set(chunk.subarray(at, at + n), headerUsed);
      headerUsed += n;
      at += n;
      cursor += n;
      if (headerUsed === 8) {
        const view = new DataView(chunkHeader.buffer),
          size = view.getUint32(0, true),
          type = view.getUint32(4, true);
        if (
          size % 4 ||
          cursor + size > length ||
          (!chunks && type !== 0x4e4f534a) ||
          (chunks && type === 0x4e4f534a)
        )
          bad();
        if (type === 0x004e4942) {
          if (binaryLength !== undefined) bad();
          binaryLength = size;
        }
        remaining = size;
        headerUsed = 0;
        chunks++;
      }
    }
  }
  function asciiRows(text: string, final = false) {
    pending += text;
    while (rows < vertexCount) {
      const end = pending.indexOf("\n");
      if (end < 0) break;
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      if (!line) continue;
      const cells = line.split(/\s+/);
      if (
        cells.length !== columns ||
        cells.some(
          (value) =>
            !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
            !Number.isFinite(Number(value)),
        )
      )
        bad();
      rows++;
    }
    if (pending.length > 64 * 1024 && rows < vertexCount) bad();
    if (final && rows < vertexCount && pending.trim()) asciiRows("\n");
    if (final && rows !== vertexCount) bad();
    if (rows === vertexCount) pending = "";
  }
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const before = seen;
      const wasChecked = checked;
      let taken = 0;
      seen += chunk.length;
      if (seen > length) bad();
      if (extension === "glb") scanGlb(chunk);
      if (!checked) {
        const take = chunk.subarray(0, limit - headerLength);
        taken = take.length;
        headerBuffer.set(take, headerLength);
        headerLength += take.length;
        prefix = headerBuffer.subarray(0, headerLength);
        // PLY's magic may be split across small transport chunks.
        if (extension === "glb" || plyReady() || headerLength === limit)
          check();
      }
      if (checked && ascii)
        for (
          let at = Math.max(0, plyHeaderBytes - before);
          at < chunk.length && rows < vertexCount;
          at += 16 * 1024
        )
          asciiRows(
            new TextDecoder().decode(chunk.subarray(at, at + 16 * 1024)),
          );
      // Coalesce fragmented headers: retain at most one bounded prefix, not
      // millions of tiny chunks or quadratic copies/PLY text rescans.
      if (checked) {
        if (wasChecked) controller.enqueue(chunk);
        else {
          controller.enqueue(prefix);
          if (taken < chunk.length) controller.enqueue(chunk.subarray(taken));
        }
      }
    },
    flush() {
      if (seen !== length) bad();
      check(true);
      if (extension === "glb") {
        if (remaining || headerUsed || !chunks) bad();
        const embedded = (document?.buffers ?? []).filter(
          (buffer: { uri?: unknown }) => buffer.uri === undefined,
        );
        if (embedded.length > 1) bad();
        if (embedded.length) {
          const n = embedded[0].byteLength;
          if (
            !Number.isSafeInteger(n) ||
            n < 0 ||
            binaryLength === undefined ||
            binaryLength < n ||
            binaryLength - n > 3
          )
            bad();
        }
      } else {
        if (seen < plyMinimum) bad();
        if (ascii) asciiRows("", true);
      }
    },
  });
  return { stream, checked: () => checked };
}

/** Read/validate only the bounded header before allowing an R2 write. */
export async function hostAssetBody(
  body: ReadableStream<Uint8Array>,
  extension: string,
  length: number,
) {
  const validator = hostAssetStream(extension, length);
  const reader = body.pipeThrough(validator.stream).getReader();
  const prefix: Uint8Array[] = [];
  try {
    while (!validator.checked()) {
      const next = await reader.read();
      if (next.done) break;
      prefix.push(next.value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    throw new ApiError(400, "Invalid file header or length");
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of prefix) controller.enqueue(chunk);
    },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
