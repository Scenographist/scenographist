import { ApiError } from "./errors";

/** File types a person may upload, with the extension each is stored under. */
export const UPLOAD_TYPES: ReadonlyMap<string, string> = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["application/pdf", "pdf"],
  ["model/stl", "stl"],
  ["model/gltf-binary", "glb"],
  // Any other bytes. Never previewed or decoded on the strength of this type.
  ["application/octet-stream", "bin"],
]);

const text = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));

/**
 * Whether bytes begin the way their declared type must. This is a header check:
 * it stops one format being stored as another, and says nothing about whether
 * the file decodes or is safe.
 */
export function matchesUploadType(bytes: Uint8Array, contentType: string): boolean {
  switch (contentType) {
    case "image/png":
      return text(bytes, 0, 8) === "\x89PNG\r\n\x1a\n";
    case "image/jpeg":
      return text(bytes, 0, 3) === "\xff\xd8\xff";
    case "image/webp":
      return text(bytes, 0, 4) === "RIFF" && text(bytes, 8, 12) === "WEBP";
    // Stored by POST /api/projects/:id/sounds only, which also reads the format.
    case "audio/wav":
      return text(bytes, 0, 4) === "RIFF" && text(bytes, 8, 12) === "WAVE";
    case "image/gif":
      return /^GIF8[79]a$/.test(text(bytes, 0, 6));
    case "application/pdf":
      return text(bytes, 0, 5) === "%PDF-";
    case "model/gltf-binary": {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return bytes.length >= 12 && text(bytes, 0, 4) === "glTF" && view.getUint32(4, true) === 2 && view.getUint32(8, true) >= 12 && view.getUint32(8, true) <= bytes.length;
    }
    case "model/stl": {
      // Binary STL has no signature, but the triangles it counts must all be there.
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return (bytes.length > 84 && 84 + 50 * view.getUint32(80, true) <= bytes.length) || /^\s*solid\b/.test(text(bytes, 0, 64));
    }
    case "application/octet-stream":
      return true;
    default:
      return false;
  }
}

export function requireUploadType(bytes: ArrayBuffer | Uint8Array, contentType: string): void {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!matchesUploadType(view, contentType))
    throw new ApiError(415, "The file's content does not match its type. Export or save it again, then upload that copy.");
}
