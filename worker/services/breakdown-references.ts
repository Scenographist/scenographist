import { MAX_REFERENCE_IMAGE_BYTES, MAX_REFERENCE_TOTAL_BYTES, REFERENCE_IMAGE_TYPES } from "../../shared/breakdown";
import type { Env } from "../env";
import { ApiError } from "../lib/errors";
import { projectFileRevoked } from "./file-scan";
import { ownsKey } from "../lib/storage-keys";

/** Reject bad references before inserting a run or making a model call. */
export async function validateBreakdownReferences(env: Env, userId: string, keys: string[]) {
  let total = 0;
  if (new Set(keys).size !== keys.length) throw new ApiError(400, "Choose each reference image only once");
  for (const key of keys) {
    if (!ownsKey(userId, key))
      throw new ApiError(400, "Reference image must belong to you");
    const file = /^users\/[^/]+\/projects\/([^/]+)\/files\/([0-9a-f]{64})$/.exec(key);
    const asset = file && await projectFileRevoked(env, userId, file[1], file[2]) ? null : await env.BUCKET.head(key);
    const type = asset?.httpMetadata?.contentType ?? "";
    if (!asset || !(REFERENCE_IMAGE_TYPES as readonly string[]).includes(type))
      throw new ApiError(400, "Reference images must be uploaded PNG, JPEG or WebP files");
    if (!asset.size || asset.size > MAX_REFERENCE_IMAGE_BYTES)
      throw new ApiError(400, "Each reference image must be non-empty and at most 5 MB");
    total += asset.size;
    if (total > MAX_REFERENCE_TOTAL_BYTES)
      throw new ApiError(400, "Reference images must total at most 15 MB");
    // Bounded signature check, not a claim of full codec validation.
    const header = await env.BUCKET.get(key, { range: { offset: 0, length: 12 } });
    const bytes = new Uint8Array(await header?.arrayBuffer() ?? new ArrayBuffer(0));
    const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
    const valid = type === "image/png"
      ? [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)
      : type === "image/jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
    if (!valid) throw new ApiError(400, "Reference image header does not match its PNG, JPEG or WebP type");
  }
}
