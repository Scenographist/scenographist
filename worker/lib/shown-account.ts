import type { Context } from "hono";
import type { AppEnv } from "../env";
import { SHOWN_ACCOUNT_HEADER } from "../../shared/scene-creation";
import { ApiError } from "./errors";

/** Refuse a request sent from a page that still shows another account. A page that
 * sends no header is taken at its session's word, as before. */
export function requireShownAccount(c: Context<AppEnv>) {
  const shown = c.req.header(SHOWN_ACCOUNT_HEADER);
  if (shown && shown !== c.get("userId"))
    throw new ApiError(401, "This browser is now signed in to another account. Nothing was created.");
}
