import { MAX_THUMBNAIL_BYTES, THUMBNAIL_EDGE, type ProjectFile } from "@shared/files";

/** A small WebP (or PNG, where a browser has no WebP encoder) of an image, or null when it cannot be made. */
async function smallPicture(file: Blob): Promise<Blob | null> {
  if (typeof createImageBitmap !== "function") return null;
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, THUMBNAIL_EDGE / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.8));
    return blob && blob.size <= MAX_THUMBNAIL_BYTES ? blob : null;
  } finally {
    image.close();
  }
}

/** Save the small picture Files shows. Without one the file keeps its icon, so a failure changes nothing else. */
export async function saveThumbnail(file: Blob, saved: ProjectFile): Promise<void> {
  if (!saved.contentType.startsWith("image/") || saved.thumbnailUrl) return;
  try {
    const picture = await smallPicture(file);
    if (!picture) return;
    await fetch(`${saved.url}/thumbnail`, {
      method: "PUT", body: picture, headers: { "Content-Type": picture.type }, credentials: "include", signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // Not a picture this browser can read, or the connection was lost.
  }
}

/** Remove an uploaded reference nobody uses. The server keeps one that is used. */
export function discardReference(key: string): void {
  void fetch(`/api/assets/${key}`, { method: "DELETE", credentials: "include", keepalive: true }).catch(() => {});
}
