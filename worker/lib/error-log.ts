/**
 * One shape for logging a failure nobody handled: the error's class, its
 * message and the top of its stack, next to the correlation id and the route
 * group, so a 500 or a failed sweep can be told apart from the log alone.
 *
 * Messages and stacks can quote whatever the failing code was holding, so
 * every piece goes through the same redaction the admin console uses
 * (shared/admin.ts): email addresses, credentials, storage keys and addresses
 * with a query string are replaced before anything is written. Each piece is
 * cut to a fixed size as well.
 */
import { redactPrivate } from "../../shared/admin";

export const ERROR_LOG_LIMITS = { name: 80, message: 500, stack: 2_000, stackLines: 12 } as const;

/**
 * Redact, then cut to `max`. The text is first cut to a few times `max` so a
 * huge value costs little to scan; the word that cut lands in is dropped,
 * because half a credential no longer looks like one.
 */
export function safeText(value: unknown, max: number): string {
  let text = typeof value === "string" ? value : String(value);
  const ceiling = max * 4;
  if (text.length > ceiling) {
    text = text.slice(0, ceiling);
    const lastGap = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"), text.lastIndexOf("\t"));
    if (lastGap > 0) text = text.slice(0, lastGap);
  }
  return redactPrivate(text).slice(0, max);
}

/** A class name as written in code; anything else reads as "Error". */
export function safeName(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z_$][A-Za-z0-9_$.]{0,79}$/.test(value) ? value : "Error";
}

/** The first lines of a stack, redacted and cut. Null when there is none. */
export function safeStack(value: unknown, max: number = ERROR_LOG_LIMITS.stack): string | null {
  if (typeof value !== "string" || !value) return null;
  return safeText(value, max).split("\n").slice(0, ERROR_LOG_LIMITS.stackLines).join("\n");
}

export interface ErrorDetail {
  name: string;
  message: string;
  stack: string | null;
  /** The error this one wraps, one level down, when there is one. */
  cause?: { name: string; message: string };
}

export function describeError(err: unknown): ErrorDetail {
  if (!(err instanceof Error)) {
    return { name: "NonError", message: safeText(typeof err === "string" ? err : typeof err, ERROR_LOG_LIMITS.message), stack: null };
  }
  const detail: ErrorDetail = {
    name: safeName(err.name),
    message: safeText(err.message, ERROR_LOG_LIMITS.message),
    stack: safeStack(err.stack),
  };
  if (err.cause instanceof Error) {
    detail.cause = { name: safeName(err.cause.name), message: safeText(err.cause.message, ERROR_LOG_LIMITS.message) };
  }
  return detail;
}

/** Write one failure to the log. `context` must hold labels and ids only. */
export function logError(
  event: string,
  err: unknown,
  context: { correlationId: string | null; routeGroup: string } & Record<string, string | null>,
): void {
  console.error(event, { ...context, error: describeError(err) });
}

/** The label scheduled work is logged under, where a request has a route group. */
export const CRON_ROUTE_GROUP = "(cron)";

/** A catch handler for one scheduled job: logs the failure, never rethrows. */
export const cronFailure = (event: string, job: string, correlationId: string) => (err: unknown) =>
  logError(event, err, { correlationId, routeGroup: CRON_ROUTE_GROUP, job });
