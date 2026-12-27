/**
 * One shape for logging a failure nobody handled: the error's class, its
 * message and the top of its stack, next to the correlation id and the route
 * group, so a 500 or a failed sweep can be told apart from the log alone.
 *
 * Messages and stacks can quote whatever the failing code was holding, so
 * every piece goes through two redactors before anything is written: the one
 * for stored CI evidence (scripts/intelligence/redact.mjs), which reads
 * credentials in JSON, headers and escaped text, and the admin console's
 * (shared/admin.ts), which knows storage keys and addresses with a query
 * string. The rules below are for logs only: they remove more than they must,
 * which would be wrong for text a person reads. Each piece is cut to a fixed
 * size as well, and very long unbroken runs are removed.
 */
import { redactString } from "../../scripts/intelligence/redact.mjs";
import { normalizeForScan, redactPrivate, REDACTED } from "../../shared/admin";

export const ERROR_LOG_LIMITS = { name: 80, message: 500, stack: 2_000, stackLines: 12 } as const;

/** IPv6 in full, or shortened with "::", its colons as they are or percent-encoded. */
const IPV6 = (() => {
  const hex = "[0-9a-f]{1,4}";
  const colon = "(?::|%(?:25){0,3}3a)";
  const ipv4 = "\\d{1,3}(?:\\.\\d{1,3}){3}";
  // Not inside a word. What follows a written-out escape or a colour code only looks as if it were.
  const start = "(?:(?<![\\p{L}\\p{M}\\p{N}])|(?<=\\\\(?:[nrt]|x[0-9a-f]{2}|u[0-9a-f]{4})|%(?:25){0,3}[0-9a-f]{2}|\\[[0-9;:]{0,32}m))";
  // Names in code: "a::add" or "::b", hex letters only; "a1::b_c"; "f32::a1::go"; "std::a1::b". Other short ones, such as "c3::d3", cannot be told from an address.
  const name = [
    `[a-f]{0,4}${colon}{2}[a-f]{0,4}(?!${colon}?[0-9a-f])`,
    `(?:${hex})?${colon}{2}(?:${hex})?(?:_|${colon}{2}[\\p{L}_])`,
    `(?<=\\p{L}${colon}{2})${hex}${colon}{2}[a-f]`,
  ].join("|");
  const full = `(?:${hex}${colon}){6}(?:${hex}${colon}${hex}|${ipv4})`;
  const groups = `${hex}(?:${colon}${hex}){0,6}`;
  const short = `(?:${groups})?${colon}{2}(?:${groups}(?:(?:\\.\\d{1,3}){3})?)?`;
  return new RegExp(`${start}(?!${name})(?:${full}|${short})(?:%[\\w.-]{1,32})?(?![\\p{L}\\p{M}\\p{N}])`, "giu");
})();

const LOG_ONLY: [RegExp, string][] = [
  // JSON.parse quotes the text it could not read, quotes and all. The end may have been cut off.
  // The excerpt may hold quotes, and V8 ends a long one with "... is not valid JSON".
  [/(\bUnexpected (?:token|non-whitespace|end|number|string)\b[^"\n]{0,60})(?:\.{3})?"[\s\S]{0,400}?"(?:\.{3})? is not valid JSON/g, `$1${REDACTED} is not valid JSON`],
  [/"[^"\n]*"(?:\.{3})? is not valid JSON/g, `${REDACTED} is not valid JSON`],
  // The end was cut off, so nothing after the opening quote is known to be safe on that line.
  [/(\bUnexpected token\b[^"\n]{0,60}(?:\.{3})?")(?!\[redacted)[^"\n]*$/gm, `$1${REDACTED}`],
  [/(\b(?:Unexpected identifier|Unterminated string)\b[^"'\n]{0,20}["'])[^"'\n]*/g, `$1${REDACTED}`],
  // Whatever follows the scheme, even a token without a digit.
  [/\b(bearer|basic)(?:\s|%20|["'\\:=+<])+[A-Za-z0-9._~+/=%-]{8,}/gi, `$1 ${REDACTED}`],
  // Names too ordinary for the shared redactor.
  [/(?<![A-Za-z0-9])((?:user[_-]?)?session(?:[_-]?id)?|sid|pass(?:phrase|code)?|pwd|pin|otp)(["'\\]*\s*[:=]\s*["'\\]*)[^\s"'\\,;}&]+/gi, `$1$2${REDACTED}`],
  // The name of the value may have gone with the address before it: "a@example.test.session=...".
  [/\[redacted\]=[^\s"'\\,;}&]+/g, `${REDACTED}=${REDACTED}`],
  // Padded base64, before its parts are taken for words.
  [/[A-Za-z0-9+/]{27,}={1,2}/g, REDACTED],
  // This app's session, review and reset tokens: 43 base64url characters, no prefix. Shorter ones only when they look random.
  [/[A-Za-z0-9_-]{40,}/g, REDACTED],
  [/(?<![A-Za-z0-9_-])(?=[A-Za-z_-]*\d)(?=[a-z0-9_-]*[A-Z])(?=[A-Z0-9_-]*[a-z])[A-Za-z0-9_-]{28,}/g, REDACTED],
  [IPV6, REDACTED], // Before IPv4, which may be its last part.
  [/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?!\.?\d)/g, REDACTED],
];

/**
 * An email address in any alphabet, also percent-encoded. It starts only where
 * a run of these characters does, and a run is at most MAX_RUN long, so the
 * scan stays short.
 */
const ANY_EMAIL =
  /(?<![\p{L}\p{M}\p{N}\p{Cf}._%+-])[\p{L}\p{M}\p{N}\p{Cf}._%+-]{1,200}(?:[@\uFF20]|%(?:25){0,3}40)(?:[\p{L}\p{M}\p{N}\p{Cf}%-]{1,200}\.){1,8}[\p{L}%][\p{L}\p{M}\p{N}\p{Cf}%-]{1,200}/gu;
/** The name and password in "https://name:password@host". They go first: a name that is an email address would hide where the password starts. */
const URL_LOGIN = /(:\/\/)[^\s/?#:]{1,200}:[^\s/?#]{1,200}@/g;
/**
 * The shared redactors read ASCII only and would leave the part before an
 * accented letter, so other letters in an address become "xx" first, and its
 * "@" a plain one. Nothing else changes: a match can hold more than the address
 * ("email%3D...%26password%3D..."), and the names and separators in it are what
 * those redactors find a credential by.
 */
const foldEmails = (text: string) =>
  text.replace(URL_LOGIN, `$1${REDACTED}@`).replace(ANY_EMAIL, (match) => match.replace(/\uFF20|%(?:25){0,3}40/g, "@").replace(/(?:[^\x00-\x7F]|%(?:25){0,3}[89A-F][0-9A-F])+/gi, "xx"));
/** The part of an email name before an apostrophe ("o'brien@"), which those redactors leave. */
const BEFORE_APOSTROPHE = /(?<![\p{L}\p{M}\p{N}\p{Cf}._%+'’-])[\p{L}\p{M}\p{N}\p{Cf}._%+'’-]{1,200}(?<=[\p{L}\p{M}])['’]\[redacted\]/gu;

const redactForLog = (text: string) =>
  redactPrivate(
    LOG_ONLY.reduce((out, [pattern, to]) => out.replace(pattern, to), redactString(foldEmails(text)).text.replace(/\[REDACTED:[a-z0-9-]+\]/g, REDACTED)),
  ).replace(BEFORE_APOSTROPHE, REDACTED);

/** What a very long run of characters without a space is replaced with. */
export const LONG_RUN_REMOVED = "[long text removed]";
/** How far past `max` the text is read, so a value that straddles `max` is seen whole. */
const SCAN_MARGIN = 256;
const MAX_RUN = 200;
const LONG_RUN = new RegExp(`\\S{${MAX_RUN + 1},}`, "g");
const hasLongRun = (text: string) => new RegExp(LONG_RUN.source).test(text);

/**
 * Replace every run of more than MAX_RUN characters without a space. Nothing
 * worth reading in an error is that long, the redaction patterns get slow on
 * such runs, and a run that was cut short could be the first half of a
 * credential. The redaction also reads the text in a normalized spelling
 * ("a / b" as "a/b", "%41" as "A"), which can join short runs into a long
 * one; when it does, the normalized text is used instead.
 */
function dropLongRuns(text: string): string {
  let out = text.replace(LONG_RUN, LONG_RUN_REMOVED);
  for (let round = 0; round < 3; round++) {
    const normalized = normalizeForScan(out);
    if (!hasLongRun(normalized)) return out;
    out = normalized.replace(LONG_RUN, LONG_RUN_REMOVED);
  }
  return hasLongRun(normalizeForScan(out)) ? LONG_RUN_REMOVED : out;
}

/**
 * Redact, then cut to `max`. Only a little more than `max` is ever scanned,
 * so a huge value costs little. The word the first cut lands in is dropped,
 * and so is any very long unbroken run, because half a credential no longer
 * looks like one. `prepare` may shorten the text before it is redacted.
 */
export function safeText(value: unknown, max: number, prepare?: (text: string) => string): string {
  let text = typeof value === "string" ? value : String(value);
  const ceiling = max + SCAN_MARGIN;
  if (text.length > ceiling) {
    text = text.slice(0, ceiling);
    const lastGap = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"), text.lastIndexOf("\t"));
    text = lastGap > 0 ? text.slice(0, lastGap) : LONG_RUN_REMOVED;
  }
  if (prepare) text = prepare(text);
  return redactForLog(dropLongRuns(text)).slice(0, max);
}

/**
 * For a browser report: addresses of the app's own script and style files
 * ("https://app.example/assets/scene-view-Dk3f9aB2.js?v=1") become the bare
 * file name, which is what tells one chunk of a minified build from another.
 * Only files on `origin` with a plain name are kept; the path and any query
 * are dropped, and the name still goes through the redaction. A leading "@"
 * (the Firefox and Safari frame format) becomes a space so the name is not
 * read as an email address.
 */
export function assetFileNames(origin: string): (text: string) => string {
  const escaped = origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `(@?)${escaped}/(?:[A-Za-z0-9._~-]+/){0,8}([A-Za-z0-9_-][A-Za-z0-9._-]{0,79}\\.(?:m?js|css))(?:[?#][^\\s:()]*)?(?![A-Za-z0-9._~/%-])`,
    "g",
  );
  return (text) => text.replace(pattern, (_match, at: string, file: string) => `${at ? " " : ""}${file}`);
}

/** A class name as written in code; anything else reads as "Error". */
export function safeName(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z_$][A-Za-z0-9_$.]{0,79}$/.test(value) ? value : "Error";
}

/** The first lines of a stack, redacted and cut. Null when there is none. */
export function safeStack(
  value: unknown,
  max: number = ERROR_LOG_LIMITS.stack,
  prepare?: (text: string) => string,
): string | null {
  if (typeof value !== "string" || !value) return null;
  return safeText(value, max, prepare).split("\n").slice(0, ERROR_LOG_LIMITS.stackLines).join("\n");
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

/**
 * Write one failure to the log. `context` must hold labels and ids only. It
 * never throws: an error whose own fields throw when read is logged as such,
 * so the caller still gets its answer.
 */
export function logError(
  event: string,
  err: unknown,
  context: { correlationId: string | null; routeGroup: string } & Record<string, string | null>,
): void {
  let error: ErrorDetail;
  try {
    error = describeError(err);
  } catch {
    error = { name: "UnreadableError", message: "the error could not be read", stack: null };
  }
  console.error(event, { ...context, error });
}

/** The label scheduled work is logged under, where a request has a route group. */
export const CRON_ROUTE_GROUP = "(cron)";

/** A catch handler for one scheduled job: logs the failure, never rethrows. */
export const cronFailure = (event: string, job: string, correlationId: string) => (err: unknown) =>
  logError(event, err, { correlationId, routeGroup: CRON_ROUTE_GROUP, job });
