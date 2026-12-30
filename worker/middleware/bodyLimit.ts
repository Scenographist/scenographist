/**
 * No request is larger than this, except an upload (#1263). Without it one request
 * could hold as much memory as Cloudflare accepts. Routes that need less keep their
 * own smaller limit. The largest ordinary request is a whole scene (MAX_SCENE_BYTES).
 */
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/errors";

export const MAX_REQUEST_BYTES = 2 * 1024 * 1024;

/** Each of these counts its own bytes while it reads them. */
const UPLOADS: [string, RegExp][] = [
  ["POST", /^\/api\/assets$/],
  ["PUT", /^\/api\/worlds\/scans\/upload$/],
  ["POST", /^\/api\/projects\/[^/]+\/files$/],
  // A sound and its next version, not the release and withdrawal under them.
  ["POST", /^\/api\/projects\/[^/]+\/sounds(\/[^/]+)?$/],
  ["PUT", /^\/api\/host-files\/[^/]+\/[^/]+$/],
  ["PUT", /^\/api\/fleet\/v1\/attempts\/[^/]+\/[^/]+\/outputs\/[^/]+$/],
];

const limit = bodyLimit({
  maxSize: MAX_REQUEST_BYTES,
  onError: () => { throw new ApiError(413, "This request is too large", { reason: "request_too_large", limitBytes: MAX_REQUEST_BYTES }); },
});

export const requestSize = createMiddleware<AppEnv>((c, next) =>
  UPLOADS.some(([method, path]) => method === c.req.method && path.test(c.req.path)) ? next() : limit(c, next));
