import { ApiError } from "./errors";

export const PROVIDER_REQUEST_MS = 20_000;
export const MAX_PROVIDER_JSON_BYTES = 1024 * 1024;
/** Only an explicit pre-acceptance refusal may be automatically resubmitted. */
export class SubmissionBusy extends ApiError {
  constructor() {
    super(503, "The provider is busy. The job will be retried.");
  }
}
export class SubmissionUnknown extends ApiError {
  constructor() {
    super(
      409,
      "Submission outcome is unknown; inspect the provider before retrying.",
    );
  }
}

export function untilAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("Provider request timed out"));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Bounded JSON and request lifetime, no redirects or provider response/secret logging. */
export async function providerJson<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const submission = (init.method ?? "GET") !== "GET";
  const signal = AbortSignal.timeout(PROVIDER_REQUEST_MS);
  let response: Response;
  try {
    response = await untilAbort(
      fetch(url, { ...init, signal, redirect: "error" }).then((r) => {
        if (signal.aborted) void r.body?.cancel().catch(() => undefined);
        return r;
      }),
      signal,
    );
  } catch {
    throw submission
      ? new SubmissionUnknown()
      : new ApiError(503, "Provider status is temporarily unavailable.");
  }
  if (!response.ok) {
    if (response.body)
      await untilAbort(response.body.cancel(), signal).catch(() => undefined);
    if (submission && response.status >= 500) throw new SubmissionUnknown();
    if (submission && response.status === 429) throw new SubmissionBusy();
    throw new ApiError(
      response.status === 429 || response.status >= 500 ? 503 : 422,
      "The provider rejected the request.",
    );
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    if (!reader) throw new Error("Empty response");
    const declared = response.headers.get("Content-Length");
    if (
      declared &&
      (!/^\d+$/.test(declared) || Number(declared) > MAX_PROVIDER_JSON_BYTES)
    )
      throw new Error("Oversized response");
    while (true) {
      signal.throwIfAborted();
      const part = await untilAbort(reader.read(), signal);
      if (part.done) break;
      length += part.value.length;
      if (length > MAX_PROVIDER_JSON_BYTES)
        throw new Error("Oversized response");
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
    ) as T;
  } catch {
    if (reader)
      await untilAbort(reader.cancel(), signal).catch(() => undefined);
    throw submission
      ? new SubmissionUnknown()
      : new ApiError(502, "Provider status returned invalid data.");
  } finally {
    reader?.releaseLock();
  }
}
