import { notFound } from "./errors";

/** Read a stored file, or the one byte range a request asks for. */
export async function readMedia(bucket: R2Bucket, key: string, request: Request, missing = "Asset not found") {
  // Resolve a single range against stored size; R2 may otherwise return a
  // zero-length 206 for an offset beyond EOF. Invalid/multipart ranges are
  // ignored (full response), as permitted by HTTP Range semantics.
  const ranged = request.headers.get("Range");
  let requested: { offset: number; length: number } | undefined;
  if (ranged) {
    const head = await bucket.head(key);
    if (!head) throw notFound(missing);
    const ifRange = request.headers.get("If-Range");
    const match = /^bytes=(\d*)-(\d*)$/.exec(ranged);
    if (match && (!ifRange || ifRange === head.httpEtag)) {
      const suffix = match[1] === "", first = Number(match[1]), last = Number(match[2]);
      const offset = suffix ? Math.max(0, head.size - last) : first;
      const end = suffix || match[2] === "" ? head.size - 1 : Math.min(last, head.size - 1);
      if ((!match[1] && !match[2]) || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || offset >= head.size || end < offset || (suffix && last === 0))
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${head.size}`, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store" } });
      requested = { offset, length: end - offset + 1 };
    }
  }
  const object = await bucket.get(key, requested ? { range: requested } : undefined);
  if (!object) throw notFound(missing);

  return { object, range: requested };
}

export function mediaResponse(object: R2ObjectBody, headers: Headers, range?: { offset: number; length: number }) {
  headers.set("Accept-Ranges", "bytes");
  if (range) {
    headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
    headers.set("Content-Length", String(range.length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { headers });
}
