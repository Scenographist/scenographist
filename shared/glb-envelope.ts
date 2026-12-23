/** Validate the GLB envelope before handing untrusted stored bytes to Three.
 * Studio assets are self-contained: external dependencies cannot be resolved
 * through the owned-asset API and must not trigger arbitrary network requests. */
export function validateGlb(data: ArrayBuffer | Uint8Array) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67)
    throw new Error("Stored asset is not GLB; showing its measured box");
  if (view.getUint32(4, true) !== 2) throw new Error("Unsupported GLB version");
  if (view.getUint32(8, true) !== bytes.byteLength)
    throw new Error("Invalid GLB length");
  let offset = 12,
    document: Record<string, any> | undefined,
    binary = false;
  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength) throw new Error("Truncated GLB chunk");
    const length = view.getUint32(offset, true),
      type = view.getUint32(offset + 4, true);
    if (length % 4 || length > bytes.byteLength - offset - 8)
      throw new Error("Invalid GLB chunk length");
    if (offset === 12 && type !== 0x4e4f534a)
      throw new Error("GLB JSON chunk must be first");
    if (type === 0x4e4f534a) {
      if (document) throw new Error("Duplicate GLB JSON chunk");
      document = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
          bytes.subarray(offset + 8, offset + 8 + length),
        ),
      );
    } else if (type === 0x004e4942) {
      if (binary) throw new Error("Duplicate GLB binary chunk");
      binary = true;
    }
    offset += 8 + length;
  }
  if (!document || document.asset?.version !== "2.0")
    throw new Error("Invalid GLB document");
  for (const resource of [
    ...(document.buffers ?? []),
    ...(document.images ?? []),
  ]) {
    if (
      resource.uri !== undefined &&
      (typeof resource.uri !== "string" || !resource.uri.startsWith("data:"))
    )
      throw new Error("GLB must embed its buffers and textures");
  }
  return document;
}
