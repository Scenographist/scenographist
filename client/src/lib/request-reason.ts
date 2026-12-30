/** apiRequest errors read "422: {json}"; a fetch that never got a reply has no status. */
export function errorStatus(error: unknown): number | undefined {
  const status = /^(\d{3}):/.exec(error instanceof Error ? error.message : "")?.[1];
  return status ? Number(status) : undefined;
}

/** What a refusal says besides its sentence, or undefined. */
export function refusalDetails(error: unknown): Record<string, unknown> | undefined {
  try {
    return (JSON.parse((error as Error).message.replace(/^\d{3}:\s*/, "")) as { details?: Record<string, unknown> } | null)?.details;
  } catch {
    return undefined;
  }
}

/** No reply, or one from in between: nobody can tell from here whether the request was carried out. */
export const outcomeUnknown = (error: unknown) => (errorStatus(error) ?? 500) >= 500 && !refusalDetails(error)?.reason;

const TRANSPORT = /^(failed to fetch|load failed|networkerror\b.*|network error|fetch failed)$/i;

/** The server's own sentence, or plain words: never raw JSON, a page of HTML or the browser's "Failed to fetch". */
export function serverReason(message: string): string {
  if (TRANSPORT.test(message.trim())) return "Scenographist could not be reached. Check your connection.";
  const status = Number(/^(\d{3}):/.exec(message)?.[1] ?? 0);
  if (status === 401) return "Your session has ended. Sign in again.";
  const body = message.replace(/^\d{3}:\s*/, "").trim();
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown } | null;
    for (const text of [parsed?.error, parsed?.message]) if (typeof text === "string" && text) return text;
  } catch {
    if (body && !/^[<{[]/.test(body)) return body;
  }
  return status >= 500 ? "Scenographist is not answering right now." : "The request was refused.";
}
