/**
 * Super admin contract pieces shared by the Worker and the operations console
 * (#126, #128, #129).
 *
 * - ADMIN_CONTRACT_VERSION: the version of the GET /api/admin/overview
 *   response shape, documented in docs/super-admin.md. Bump it on any change a
 *   reader has to know about; additive fields documented as optional do not
 *   need a bump only if older readers can ignore them safely.
 * - The private-shape detector: one definition of what free text written into
 *   the admin trail (grant and revoke reasons) must not contain. The Worker
 *   refuses such text at input and redacts it on readback; the console uses
 *   the same patterns before showing any server text.
 */

/**
 * Version 2: per-provider status, sourceAsOf, retry aggregates, stale API figures as null.
 * Version 3 (from the unpushed review fixes d798402): queue workloads add
 * blockedLast24h / interruptedLast24h / cancelledLast24h (#159 statuses;
 * blocked and interrupted are null for exports, whose cancellations come from
 * #160's cancelled_at), interrupted jobs degrade the queue section, and an
 * owner-cancelled export counts as cancelled, never as failed (exports
 * section cancelledLast24h; the incident drill-down reports 'cancelled').
 */
export const ADMIN_CONTRACT_VERSION = 3;

/** What a matched span is replaced with on readback. */
export const REDACTED = "[redacted]";

export type PrivateShape = "email" | "object-key" | "token" | "url-query";

/**
 * Text shaped like an email address: an "@" followed by a domain name, with
 * or without a local part and with spaces allowed around the "@". "@oncall"
 * (no dot-separated domain) is ordinary text.
 */
const EMAIL = /(?:[A-Za-z0-9._%+-]+(?=@))?@\s*[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+/g;

/**
 * R2 object keys. The Worker's real layouts (worker/routes/exports.ts,
 * worker/routes/assets.ts, worker/services/generation.ts,
 * worker/durable/GenerationJob.ts, worker/services/export/*) are:
 *   users/<userId>/models/<jobId>.glb (and .fbx, .usdz, .obj, -thumbnail.png)
 *   users/<userId>/layouts/<jobId>/<part>.glb
 *   users/<userId>/worlds/<objectId>/<jobId>/...  and  worlds/scans/<id>.spz
 *   users/<userId>/exports/<packageId>/<path>
 *   users/<userId>/<YYYY-MM-DD>/<assetId>.<ext>
 *   models/<objectId>.glb, cut-lists/<objectId>.csv (paths inside packages)
 * A known top-level prefix followed by a path is a key when the path ends in
 * a file extension or one of its segments after the prefix carries a digit
 * (an id); "users/admins/support" or the route "/api/worlds/scans/upload" is
 * prose or a route, not a key. Any other path of two or more segments that
 * ends in a file extension and has a segment carrying a digit is a key too.
 * Version segments ("v2", "v1.4") do not count as ids.
 */
const KEY_PREFIXES = "users|exports|scenes|projects|layouts|models|worlds|lods|takes|thumbnails|uploads|assets|cut-lists";
const KNOWN_KEY = new RegExp(
  `(?<![A-Za-z0-9_-])(?:${KEY_PREFIXES})/[A-Za-z0-9._~%-]+(?:/[^\\s"'<>]*|\\.[A-Za-z0-9]{1,8}\\b)`,
  "gi",
);
const PATH_WITH_EXTENSION = /(?<![A-Za-z0-9_-])(?:[A-Za-z0-9._~%-]+\/)+[A-Za-z0-9._~%-]*\.[A-Za-z0-9]{1,8}\b/g;
const VERSION_SEGMENT = /^v\d+(?:\.\d+)*$/i;
const pathHasId = (path: string) => path.split("/").some((segment) => /\d/.test(segment) && !VERSION_SEGMENT.test(segment));
const ENDS_IN_EXTENSION = /\.[A-Za-z0-9]{1,8}[)\].,;:!?]*$/;
const isKnownKey = (match: string) => {
  const rest = match.slice(match.indexOf("/") + 1);
  return ENDS_IN_EXTENSION.test(rest) || pathHasId(rest);
};

/** URLs that carry a query string (signed URLs, tokens in parameters). */
const URL_WITH_QUERY = /\b[a-z][a-z0-9+.-]*:\/\/[^\s?#]*\?[^\s]+/gi;

/**
 * Credentials: bearer values, this app's MCP tokens (sgt_...), the session
 * cookie, key=value secrets, and long random-looking runs (hex of 32 or more,
 * or base64/base64url runs of 20 or more with a piece between separators of
 * 16 or more characters mixing letters and digits). UUIDs (user ids) are
 * 8-4-4-4-12 and never reach 16 characters between hyphens, so they stay
 * readable.
 */
const BEARER = /\bbearer\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{8,}/gi;
const APP_TOKEN = /\bsgt_[A-Za-z0-9_-]{8,}/g;
const ASSIGNED_SECRET =
  /\b(?:scenographist_session|session|token|access_token|refresh_token|secret|api[_-]?key|password|passwd|authorization)\s*[=:]\s*(?=[^\s,;]*\d)[^\s,;]{8,}/gi;
/**
 * Provider credentials with a fixed prefix, whose bodies can be letters only
 * or split by "_" into pieces shorter than RANDOM_RUN's threshold.
 */
const PREFIXED_SECRET =
  /\b(?:(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|whsec_[A-Za-z0-9+/=]{16,})/g;
const LONG_HEX = /\b[0-9a-fA-F]{32,}\b/g;
const RANDOM_RUN = /[A-Za-z0-9+/_=-]{20,}/g;
const randomLooking = (run: string) =>
  run
    .split(/[-_./+=]/)
    .some((piece) => piece.length >= 16 && /\d/.test(piece) && /[A-Za-z]/.test(piece));

interface Rule {
  shape: PrivateShape;
  pattern: RegExp;
  keep?: (match: string) => boolean;
}

/** Order matters for redaction: wider shapes first, so a URL is replaced whole. */
const RULES: Rule[] = [
  { shape: "url-query", pattern: URL_WITH_QUERY },
  { shape: "email", pattern: EMAIL },
  { shape: "token", pattern: BEARER },
  { shape: "token", pattern: APP_TOKEN },
  { shape: "token", pattern: ASSIGNED_SECRET },
  { shape: "token", pattern: PREFIXED_SECRET },
  { shape: "object-key", pattern: KNOWN_KEY, keep: (m) => !isKnownKey(m) },
  { shape: "object-key", pattern: PATH_WITH_EXTENSION, keep: (m) => !pathHasId(m) },
  { shape: "token", pattern: LONG_HEX },
  { shape: "token", pattern: RANDOM_RUN, keep: (m) => !randomLooking(m) },
];

/**
 * The text as the detector scans it, so non-canonical spellings of a shape
 * are caught: NFKC (fullwidth "＠", "／", "：" become ASCII), invisible
 * characters removed, percent-encoding decoded (up to three rounds), "\\" and
 * other slash look-alikes mapped to "/", spaces around "/" dropped, and
 * defanged "[.]" / "[at]" restored.
 */
export function normalizeForScan(text: string): string {
  let s = text;
  for (let round = 0; round < 3; round++) {
    const decoded = s.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
      }
    });
    if (decoded === s) break;
    s = decoded;
  }
  return s
    .normalize("NFKC")
    .replace(/[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, "")
    .replace(/[\\\u2044\u2215\u29F8\uFF0F]/g, "/")
    .replace(/[ \t]*\/[ \t]*/g, "/")
    .replace(/\[\.\]|\(\.\)|\[dot\]|\{\.\}/gi, ".")
    .replace(/\[at\]|\[@\]|\(@\)|\{at\}/gi, "@");
}

function scan(text: string): PrivateShape | null {
  for (const rule of RULES) {
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      if (!rule.keep?.(match[0])) return rule.shape;
      if (match[0] === "") pattern.lastIndex++;
    }
  }
  return null;
}

function redactSpans(text: string): string {
  let out = text;
  for (const rule of RULES) {
    out = out.replace(rule.pattern, (match) => (rule.keep?.(match) ? match : REDACTED));
  }
  return out;
}

/** The first private shape found in the text or in its normalized spelling, or null. */
export function findPrivateShape(text: string): PrivateShape | null {
  return scan(text) ?? scan(normalizeForScan(text));
}

/**
 * The text with every private-shaped span replaced by REDACTED. Spans are
 * replaced in the text as written; if a non-canonical spelling is still left
 * after that, the normalized text is redacted instead, and if even that leaves
 * a shape the whole value is withheld.
 */
export function redactPrivate(text: string): string;
export function redactPrivate(text: string | null): string | null;
export function redactPrivate(text: string | null): string | null {
  if (text === null) return null;
  let out = redactSpans(text);
  for (let round = 0; round < 3; round++) {
    const normalized = normalizeForScan(out);
    if (scan(normalized) === null) return out;
    out = redactSpans(normalized);
  }
  return findPrivateShape(out) === null ? out : REDACTED;
}

/** The 400 message for a reason that carries a private shape. */
export function privateShapeMessage(shape: PrivateShape): string {
  switch (shape) {
    case "email":
      return "The reason must not contain an email address; refer to people by user id";
    case "object-key":
      return "The reason must not contain a storage key or file path; refer to jobs and exports by id";
    case "url-query":
      return "The reason must not contain a URL with a query string";
    case "token":
      return "The reason must not contain a token, session value or secret";
  }
}
