import type { Env } from "../env";
import { hostAssetBody } from "./hostAsset";
import { untilAbort } from "./providerHttp";
export const MAX_PROVIDER_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_UNSIZED_PROVIDER_BYTES = 8 * 1024 * 1024;

/** The provider answered, but not with the file. */
export class ProviderAssetError extends Error {
  constructor(readonly status: number) {
    super("Provider asset download failed");
  }
}

/** Validate each redirect target before any request, without forwarding credentials. */
export function providerAssetUrl(value: string, base?: URL) {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new Error("Invalid provider asset URL");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    !url.hostname.includes(".") ||
    /^[\d.]+$/.test(url.hostname) ||
    url.hostname.includes(":") ||
    /\.(localhost|local|internal)$/.test(url.hostname)
  )
    throw new Error("Invalid provider asset URL");
  return url;
}

/** Known-size assets stream to R2; unknown-size responses have a smaller memory cap. */
export async function copyProviderAsset(
  env: Env,
  value: string,
  key: string,
  format: string,
  metadata: Record<string, string>,
  contentType: string,
  options: {
    signal?: AbortSignal;
    maxBytes?: number;
    /** Checked for the address and for every redirect, before it is contacted. */
    allow?: (url: URL) => boolean;
    /** SHA-256 (hex) of the bytes received, once they are all stored. */
    onDigest?: (sha256: string) => void;
  } = {},
) {
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(60_000)])
    : AbortSignal.timeout(60_000);
  const maximum = Math.min(
    MAX_PROVIDER_FILE_BYTES,
    options.maxBytes ?? MAX_PROVIDER_FILE_BYTES,
  );
  let response: Response | undefined,
    url = providerAssetUrl(value);
  for (let redirects = 0; redirects <= 3; redirects++) {
    signal.throwIfAborted();
    if (options.allow && !options.allow(url)) throw new Error("Provider asset host is not allowed");
    response = await untilAbort(
      fetch(url.toString(), {
        redirect: "manual",
        signal,
        headers: { "Accept-Encoding": "identity" },
      }),
      signal,
    );
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get("Location");
    await response.body?.cancel();
    if (!location || redirects === 3)
      throw new Error("Invalid provider asset redirect");
    url = providerAssetUrl(location, url);
  }
  if (!response?.ok || !response.body) {
    await response?.body?.cancel();
    throw new ProviderAssetError(response?.status ?? 0);
  }
  if (
    response.headers.get("Content-Encoding") &&
    response.headers.get("Content-Encoding") !== "identity"
  ) {
    await response.body.cancel();
    throw new Error("Provider asset transfer must use identity encoding");
  }
  const header = response.headers.get("Content-Length");
  const declared = header !== null ? Number(header) : null;
  if (
    header !== null &&
    (!/^\d+$/.test(header) ||
      !Number.isSafeInteger(declared) ||
      declared! <= 0 ||
      declared! > maximum)
  ) {
    await response.body.cancel();
    throw new Error("Provider asset exceeds size budget");
  }
  let body: ReadableStream<Uint8Array> | Uint8Array, length: number;
  if (declared === null) {
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = [];
    length = 0;
    try {
      while (true) {
        const next = await untilAbort(reader.read(), signal);
        if (next.done) break;
        length += next.value.length;
        if (length > Math.min(MAX_UNSIZED_PROVIDER_BYTES, maximum))
          throw new Error("Unknown-length provider asset exceeds size budget");
        chunks.push(next.value);
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      body = bytes;
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      reader.releaseLock();
    }
  } else {
    const reader = response.body.getReader();
    body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await untilAbort(reader.read(), signal);
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (error) {
          void reader.cancel().catch(() => undefined);
          controller.error(error);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
    length = declared;
  }
  if (!length) throw new Error("Empty provider asset");
  if (format === "glb" || format === "ply") {
    const input = body instanceof Uint8Array ? new Blob([body]).stream() : body;
    body = await hostAssetBody(input, format, length);
  }
  let digest: Promise<ArrayBuffer> | undefined;
  if (options.onDigest) {
    if (body instanceof Uint8Array) digest = crypto.subtle.digest("SHA-256", body);
    else {
      // Hashed as it passes. A tee would hold in memory whatever the slower side has not read.
      const sum = new crypto.DigestStream("SHA-256"), writer = sum.getWriter();
      writer.closed.catch(() => undefined);
      digest = sum.digest;
      body = body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, controller) {
            await writer.write(chunk);
            controller.enqueue(chunk);
          },
          flush: () => writer.close(),
        }),
      );
    }
    digest.catch(() => undefined);
  }
  const transfer = new AbortController();
  let completion: Promise<void> = Promise.resolve();
  if (!(body instanceof Uint8Array)) {
    const fixed = new FixedLengthStream(length);
    completion = body.pipeTo(fixed.writable, { signal: transfer.signal });
    // Observe rejection immediately, then join it with R2 settlement below.
    completion.catch(() => undefined);
    body = fixed.readable;
  }
  const copyId = crypto.randomUUID();
  try {
    const write = env.BUCKET.put(key, body, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: {
        contentType,
        cacheControl: "private, max-age=31536000, immutable",
      },
      customMetadata: { ...metadata, copyId },
    }).then(
      (stored) => {
        if (!stored) transfer.abort();
        return stored;
      },
      (error) => {
        transfer.abort();
        throw error;
      },
    );
    const outcomes = await Promise.allSettled([write, completion]);
    if (outcomes[0].status === "rejected") throw outcomes[0].reason;
    const stored = outcomes[0].value;
    if (!stored) throw new Error("Provider output already exists");
    if (outcomes[1].status === "rejected") throw outcomes[1].reason;
    if (digest)
      options.onDigest!([...new Uint8Array(await digest)].map((b) => b.toString(16).padStart(2, "0")).join(""));
    return stored.size;
  } catch (error) {
    const partial = await env.BUCKET.head(key);
    if (partial?.customMetadata?.copyId === copyId)
      await env.BUCKET.delete(key);
    throw error;
  }
}
