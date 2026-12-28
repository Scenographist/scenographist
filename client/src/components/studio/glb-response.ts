export const MAX_STUDIO_GLB_BYTES = 50 * 1024 * 1024;
/** Bound decompressed response bytes as well as an optional declared length. `received` is called as bytes arrive. */
export async function glbResponse(response: Response, received?: () => void): Promise<ArrayBuffer> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Asset HTTP ${response.status}`);
  }
  if (Number(response.headers.get("Content-Length")) > MAX_STUDIO_GLB_BYTES) {
    await response.body?.cancel();
    throw new Error("GLB exceeds the 50 MiB processing limit");
  }
  const reader = response.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      received?.();
      length += value.byteLength;
      if (length > MAX_STUDIO_GLB_BYTES) {
        await reader.cancel();
        throw new Error("GLB exceeds the 50 MiB processing limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const buffer = new ArrayBuffer(length),
    bytes = new Uint8Array(buffer);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return buffer;
}
