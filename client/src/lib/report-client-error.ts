import { CLIENT_ERROR_LIMITS as LIMITS, CLIENT_ERROR_PATH, routeShape, type ClientErrorReport } from "@shared/client-error";

/** Reports sent per page load; a crash loop must not become a request loop. */
const MAX_REPORTS = 5;
let sent = 0;
/** Failures already sent: going back to a page whose file is missing is not a new one. */
const seen = new Set<string>();

/**
 * Which build of the app this page is running: the file name of its entry
 * script, which changes with every build ("index-Dk3f9aB2.js").
 */
export function clientBuildId(): string | null {
  const src = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src");
  const name = src?.split(/[?#]/)[0].split("/").pop();
  return name ? name.slice(0, LIMITS.buildId) : null;
}

/**
 * Cut to `max` without the word the cut lands in: the server cannot recognise
 * half an address or half a credential, and would write it to the log.
 */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const kept = text.slice(0, max);
  const gap = kept.search(/\s\S*$/);
  // Without a space the whole of it is one long run, which the server removes.
  return gap > 0 ? kept.slice(0, gap) : kept;
}

export function clientErrorReport(error: unknown): ClientErrorReport {
  const known = error instanceof Error ? error : null;
  return {
    name: (known?.name ?? "NonError").slice(0, LIMITS.name),
    message: cut(known ? known.message : String(error), LIMITS.message) || "(no message)",
    ...(known?.stack ? { stack: cut(known.stack, LIMITS.stack) } : {}),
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
  try {
    const report = clientErrorReport(error);
    const failure = JSON.stringify([report.name, report.message, report.stack]);
    if (seen.has(failure)) return;
    seen.add(failure);
    sent += 1;
    void fetch(CLIENT_ERROR_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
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
  seen.clear();
}
