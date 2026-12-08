import { ApiError } from "./errors";

/** Validate bounded headers while streaming. This is a transport check, not a
 * complete glTF/PLY decoder or a claim of measured scene geometry. */
function hostAssetStream(extension: string, length: number) {
  const limit = extension === "glb" ? 1024 * 1024 + 20 : 64 * 1024;
  let prefix = new Uint8Array(),
    seen = 0,
    checked = false;
  const bad = () => {
    throw new ApiError(400, `Malformed ${extension.toUpperCase()} upload`);
  };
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
          new TextDecoder().decode(prefix.subarray(20, 20 + jsonBytes)),
        );
        if (
          doc.asset?.version !== "2.0" ||
          !Array.isArray(doc.meshes) ||
          !doc.meshes.length
        )
          bad();
      } catch {
        bad();
      }
    } else {
      const text = new TextDecoder().decode(prefix).replace(/\r\n/g, "\n");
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
    }
    checked = true;
  }
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.length;
      if (seen > length) bad();
      if (!checked) {
        const take = chunk.subarray(0, limit - prefix.length);
        const next = new Uint8Array(prefix.length + take.length);
        next.set(prefix);
        next.set(take, prefix.length);
        prefix = next;
        // PLY's magic may be split across small transport chunks.
        if (extension === "glb" || prefix.length >= 4) check();
      }
      controller.enqueue(chunk);
    },
    flush() {
      if (seen !== length) bad();
      check(true);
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
