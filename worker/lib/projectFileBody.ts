import { MAX_PROJECT_FILE_BYTES } from "../../shared/files";
import { ApiError, badRequest } from "./errors";

/** Buffer only a complete, bounded project file before hashing or writing R2.
 * Content-Length is optional, but a declared length must match the bytes. */
export async function readProjectFileBody(request: Request): Promise<ArrayBuffer> {
  const header = request.headers.get("Content-Length");
  const declared = header === null ? null : Number(header);
  if (header !== null && (!/^\d+$/.test(header) || !Number.isSafeInteger(declared)))
    throw badRequest("Invalid upload length");
  const oversized = () => new ApiError(413, `File exceeds the ${MAX_PROJECT_FILE_BYTES / 1024 / 1024}MB limit`);
  if (declared !== null && declared > MAX_PROJECT_FILE_BYTES) throw oversized();
  const reader = request.body?.getReader();
  if (!reader) throw badRequest("Empty upload");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > MAX_PROJECT_FILE_BYTES) throw oversized();
      if (declared !== null && length > declared) throw badRequest("Upload length does not match the declared length");
      chunks.push(part.value);
    }
    if (declared !== null && length !== declared) throw badRequest("Incomplete upload. Retry the original file.");
    if (length === 0) throw badRequest("Empty upload");
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes.buffer;
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof ApiError) throw error;
    throw badRequest("Upload interrupted. Retry the original file.");
  } finally {
    reader.releaseLock();
  }
}
