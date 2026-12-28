/**
 * Browser error reports (POST /api/client-errors): the size caps both sides
 * hold to, and the shape a page address is reduced to before it is sent.
 * A report carries no account detail; the Worker redacts it again and only
 * writes it to the log.
 */
export const CLIENT_ERROR_PATH = "/api/client-errors";
/** The whole JSON body, in bytes. */
export const CLIENT_ERROR_BODY_BYTES = 16_384;
export const CLIENT_ERROR_LIMITS = { name: 80, message: 500, stack: 4_000, route: 200, buildId: 120 } as const;

export interface ClientErrorReport {
  name?: string;
  message: string;
  stack?: string;
  route: string;
  buildId?: string | null;
}

/**
 * The page path with anything that could be an id or a link token replaced
 * by ":id": no query string, no fragment, and no segment that holds a digit
 * or runs past 24 characters. "/review/9f3k…" becomes "/review/:id".
 */
export function routeShape(path: string): string {
  const pathname = path.split(/[?#]/)[0];
  const shaped = pathname
    .split("/")
    .slice(0, 12)
    .map((segment) => (segment === "" || /^[a-z-]{1,24}$/.test(segment) ? segment : ":id"))
    .join("/");
  return (shaped.startsWith("/") ? shaped : `/${shaped}`).slice(0, CLIENT_ERROR_LIMITS.route);
}
