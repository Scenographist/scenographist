import { MAX_REFERENCE_IMAGE_BYTES, MAX_REFERENCE_TOTAL_BYTES, REFERENCE_IMAGE_TYPES } from "@shared/breakdown";

/** Why these files cannot be reference images of a brief, on Scenes and in New scene alike; null when they can. */
export function pictureRefusal(files: File[]): string | null {
  if (files.reduce((total, file) => total + file.size, 0) > MAX_REFERENCE_TOTAL_BYTES) return "Reference images must total at most 15 MB";
  const other = files.find((file) => !(REFERENCE_IMAGE_TYPES as readonly string[]).includes(file.type));
  if (other) return `“${other.name}” cannot be a reference image. Use PNG, JPEG or WebP images`;
  if (files.some((file) => !file.size || file.size > MAX_REFERENCE_IMAGE_BYTES)) return "Each reference image must be non-empty and at most 5 MB";
  return null;
}
