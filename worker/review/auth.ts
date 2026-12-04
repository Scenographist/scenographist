import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../env";
import { unauthorized } from "../lib/errors";

/** Placeholder review-link authenticator (#19); refuses everything until filled in. */
export const reviewLinkAuth: MiddlewareHandler<AppEnv> = async () => {
  throw unauthorized();
};
