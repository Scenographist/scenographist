import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../env";
import { unauthorized } from "../lib/errors";

/** Placeholder bearer authenticator (#21); refuses everything until filled in. */
export const bearerAuth: MiddlewareHandler<AppEnv> = async () => {
  throw unauthorized();
};
