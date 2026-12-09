/**
 * Error helpers.
 *
 * The Express build forwarded raw `error.message` to clients on the generation
 * routes, which leaks internals. Here, thrown ApiErrors carry a message that is
 * explicitly safe to show; anything else surfaces as a generic 500 while the
 * detail goes to the log.
 */
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new ApiError(400, message, details);
export const unauthorized = (message = "Unauthorized") => new ApiError(401, message);
export const forbidden = (message = "Forbidden") => new ApiError(403, message);
export const notFound = (message = "Not found") => new ApiError(404, message);
export const tooManyRequests = (message = "Too many requests. Please try again later.") =>
  new ApiError(429, message);
export const serviceUnavailable = (message: string) => new ApiError(503, message);
/**
 * A 503 for a capability this deployment cannot run (#132). `details` carries
 * the capability id and reason code from GET /api/capabilities, so a client
 * can map the refusal without parsing the message. Never a setting's value.
 */
export const capabilityRefused = (message: string, capability: string | null, reason: string) =>
  new ApiError(503, message, { capability, reason });

/**
 * Terminal error handler. Known ApiErrors keep their status and message;
 * everything else becomes an opaque 500.
 */
export function onError(err: Error, c: Context): Response {
  if (err instanceof ApiError) {
    return c.json(
      { error: err.message, ...(err.details ? { details: err.details } : {}) },
      err.status,
    );
  }

  console.error("Unhandled error:", err.stack || err.message);
  return c.json({ error: "Internal server error" }, 500);
}
