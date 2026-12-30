/**
 * Where to go after signing in. A destination travels through the login page and
 * a recovery email, so it is a closed set: OAuth consent, a paid plan's checkout,
 * or the path of an app page. Anything else is dropped, never followed.
 */
import { paidPlan, type PaidPlan } from "./plans";

export type SignInReturn =
  | { next: "oauth" }
  | { next: "checkout"; tier: PaidPlan }
  | { next: "page"; path: string };

const APP_PAGE = /^\/(?:dashboard|projects|queue|studio|apps|files|settings|tasks|voice|draw|admin)(?:\/[A-Za-z0-9_-]{1,100}){0,4}$/;

export const isAppPage = (path: unknown): path is string => typeof path === "string" && APP_PAGE.test(path);

/** Read a destination from a /login query string. */
export function signInReturn(search: string): SignInReturn | null {
  const params = new URLSearchParams(search);
  const next = params.get("next");
  const tier = params.get("tier");
  const path = params.get("path");
  if (next === "oauth") return { next };
  if (next === "checkout" && paidPlan(tier)) return { next, tier };
  if (next === "page" && isAppPage(path)) return { next, path };
  return null;
}

/** The login page that keeps this destination. */
export function loginPath(to: SignInReturn | null | undefined): string {
  return to ? `/login?${new URLSearchParams(to)}` : "/login";
}
