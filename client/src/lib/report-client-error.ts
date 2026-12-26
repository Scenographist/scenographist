import { CLIENT_ERROR_LIMITS as LIMITS, CLIENT_ERROR_PATH, routeShape, type ClientErrorReport } from "@shared/client-error";

/** Reports sent per page load; a crash loop must not become a request loop. */
const MAX_REPORTS = 5;
let sent = 0;

/**
 * Which build of the app this page is running: the file name of its entry
 * script, which changes with every build ("index-Dk3f9aB2.js").
 */
export function clientBuildId(): string | null {
  const src = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src");
  const name = src?.split(/[?#]/)[0].split("/").pop();
  return name ? name.slice(0, LIMITS.buildId) : null;
}

export function clientErrorReport(error: unknown): ClientErrorReport {
  const known = error instanceof Error ? error : null;
  return {
    name: (known?.name ?? "NonError").slice(0, LIMITS.name),
    message: (known ? known.message : String(error)).slice(0, LIMITS.message) || "(no message)",
    ...(known?.stack ? { stack: known.stack.slice(0, LIMITS.stack) } : {}),
    route: routeShape(window.location.pathname),
    buildId: clientBuildId(),
  };
}

/**
 * Tell the server the app crashed. Best effort: it never throws and never
 * waits, and a refusal (signed out, too many reports) is ignored. The server
 * removes addresses, credentials and links from the text before logging it.
 */
export function reportClientError(error: unknown): void {
  if (sent >= MAX_REPORTS) return;
  sent += 1;
  try {
    void fetch(CLIENT_ERROR_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(clientErrorReport(error)),
      credentials: "include",
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Building the report failed; the error screen still shows.
  }
}

/** For tests: start the per-page count again. */
export function resetClientErrorReports(): void {
  sent = 0;
}
