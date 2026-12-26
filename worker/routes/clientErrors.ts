/**
 * Browser error reports. When the app's error screen appears, the client
 * posts what failed here so the crash can be found without asking the person
 * for a screenshot.
 *
 * Signed-in callers only (the /api/* gate), ten a minute per account with
 * counters of its own, and a small body. Nothing is stored: the report is
 * redacted like a server error (lib/error-log.ts) and written to the log
 * with the correlation id. No account id, address or request header is
 * logged, and the page address is reduced to its shape. Addresses of the
 * app's own script files are kept as bare file names, so a frame in a
 * minified build can be traced to its chunk.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError, badRequest } from "../lib/errors";
import { assetFileNames, safeName, safeStack, safeText } from "../lib/error-log";
import { servingApiBuild } from "../lib/release";
import { rateLimit } from "../middleware/rateLimit";
import {
  CLIENT_ERROR_BODY_BYTES,
  CLIENT_ERROR_LIMITS as LIMITS,
  CLIENT_ERROR_PATH,
  routeShape,
} from "../../shared/client-error";

const clientErrors = new Hono<AppEnv>();

/** Longer values are accepted up to the body cap and cut on the way to the log. */
const reportSchema = z
  .object({
    name: z.string().max(CLIENT_ERROR_BODY_BYTES).optional(),
    message: z.string().min(1).max(CLIENT_ERROR_BODY_BYTES),
    stack: z.string().max(CLIENT_ERROR_BODY_BYTES).optional(),
    route: z.string().max(CLIENT_ERROR_BODY_BYTES),
    buildId: z.string().max(CLIENT_ERROR_BODY_BYTES).nullish(),
  })
  .strict();

const tooLarge = () => new ApiError(413, "The error report is too large.");

/** The body as text, refusing as soon as it passes the cap. */
async function boundedText(request: Request): Promise<string> {
  if (Number(request.headers.get("content-length") ?? 0) > CLIENT_ERROR_BODY_BYTES) throw tooLarge();
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > CLIENT_ERROR_BODY_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

clientErrors.post(CLIENT_ERROR_PATH, rateLimit("RL_AUTH", "client-error"), async (c) => {
  const text = await boundedText(c.req.raw);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw badRequest("Invalid request body");
  }
  const parsed = reportSchema.safeParse(raw);
  if (!parsed.success) throw badRequest("Invalid error report");
  const report = parsed.data;

  // The app's own script addresses are cut to their file names first, so the
  // chunk a minified frame points into survives the redaction.
  const ownFiles = assetFileNames(new URL(c.req.url).origin);
  const buildId = report.buildId ? safeText(report.buildId, LIMITS.buildId) : null;
  console.error("Client error report", {
    correlationId: (c.get("correlationId") as string | undefined) ?? null,
    routeGroup: "(client)",
    error: {
      name: safeName(report.name),
      message: safeText(report.message, LIMITS.message, ownFiles),
      stack: safeStack(report.stack, LIMITS.stack, ownFiles),
    },
    route: routeShape(report.route),
    buildId: buildId && /^[A-Za-z0-9._@:-]+$/.test(buildId) ? buildId : null,
    apiBuild: servingApiBuild(c.env),
  });
  return c.body(null, 204);
});

export default clientErrors;
