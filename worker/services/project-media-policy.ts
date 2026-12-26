export const PROJECT_MEDIA_ACTIONS = [
  "list", "search", "thumbnail", "range-read", "derive", "collect", "archive", "export", "review", "train",
] as const;
export type MediaAction = typeof PROJECT_MEDIA_ACTIONS[number];
export type MediaPurpose = "planning" | "display" | "adaptation" | "handoff" | "training";
type MediaRole = "owner" | "editor" | "reviewer" | "removed" | "anonymous";

export interface MediaScope { tenantId: string; projectId: string }
export interface MediaVersion extends MediaScope { sourceId: string; revision: string; digest: string }

export interface MediaGrant extends MediaScope {
  role: MediaRole;
  expiresAt: number | null;
  withdrawn: boolean;
  takeId?: string;
}

export interface MediaApproval extends MediaVersion {
  purpose: MediaPurpose;
  audience: string;
  venue: string;
  outcome: "approved" | "changes-requested" | "withdrawn";
  expiresAt: number | null;
}

export interface Verification extends MediaVersion {
  verdict: "pending" | "clean" | "rejected" | "unavailable";
  verifier: string;
  detectedMediaType?: string;
}

const ownerActions = new Set<MediaAction>(PROJECT_MEDIA_ACTIONS);
const editorActions = new Set<MediaAction>(["list", "search", "thumbnail", "range-read", "derive", "collect", "export"]);
const reviewerActions = new Set<MediaAction>(["thumbnail", "range-read", "review"]);
const purposes: Record<MediaAction, readonly MediaPurpose[]> = {
  list: ["planning"], search: ["planning"], thumbnail: ["planning", "display"],
  "range-read": ["planning", "display", "adaptation", "handoff"], derive: ["adaptation"],
  collect: ["planning"], archive: ["handoff"], export: ["handoff"], review: ["display"], train: ["training"],
};
const sameScope = (a: MediaScope, b: MediaScope) => a.tenantId === b.tenantId && a.projectId === b.projectId;
const sameVersion = (a: MediaVersion, b: MediaVersion) =>
  sameScope(a, b) && a.sourceId === b.sourceId && a.revision === b.revision && a.digest === b.digest;
const expires = (deadline: number | null, now: number) => deadline !== null && (!Number.isFinite(deadline) || now >= deadline);

export function decideProjectMedia(input: {
  grant: MediaGrant;
  media: MediaVersion;
  verification?: Verification;
  approvals: readonly MediaApproval[];
  action: MediaAction;
  purpose: MediaPurpose;
  audience: string;
  venue: string;
  takeId?: string;
  verifier: string;
  now: number;
}) {
  const { grant, media, action, verification } = input;
  const roleAllowed = grant.role === "owner" ? ownerActions.has(action)
    : grant.role === "editor" ? editorActions.has(action)
      : grant.role === "reviewer" && !!grant.takeId && grant.takeId === input.takeId
        && input.purpose === "display" && reviewerActions.has(action);
  if (!roleAllowed || !sameScope(grant, media) || grant.withdrawn
    || !Number.isFinite(input.now) || expires(grant.expiresAt, input.now)) return "not-visible";
  if (!purposes[action]?.includes(input.purpose)) return "held";
  if (!verification || !sameVersion(verification, media) || verification.verdict !== "clean"
    || !input.verifier || verification.verifier !== input.verifier) return "held";
  return approvedFor(input.approvals, media, input, input.now) ? "allowed" : "held";
}

/** Whether these decisions allow this exact version for this purpose, audience and venue. Anything unknown is a no. */
export function approvedFor(
  approvals: readonly MediaApproval[], media: MediaVersion, use: Pick<MediaApproval, "purpose" | "audience" | "venue">, now: number,
): boolean {
  const scoped = approvals.filter(approval => sameVersion(approval, media)
    && approval.purpose === use.purpose && approval.audience === use.audience && approval.venue === use.venue);
  // An explicit negative decision cannot be skipped in favor of an older approval.
  if (scoped.some(approval => approval.outcome !== "approved")) return false;
  return scoped.some(approval => !expires(approval.expiresAt, now));
}

export interface FileVerifier {
  /** Approved isolated verifier, supplied by the caller. It owns format decoding and malware checks. */
  verify(bytes: Uint8Array, signal: AbortSignal): Promise<{
    contentValid: boolean; clean: boolean; verifier: string; detectedMediaType?: string;
  }>;
}

export async function projectMediaDigest(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Produce a verdict for these exact bytes. Only a configured verifier can produce clean. */
export async function verifyProjectMedia(input: {
  version: MediaVersion;
  bytes: Uint8Array;
  maxBytes: number;
  requiredVerifier: string;
  timeoutMs: number;
  scanner?: FileVerifier;
}): Promise<Verification> {
  const { version, requiredVerifier } = input;
  const result = (verdict: Verification["verdict"]): Verification => ({ ...version, verdict, verifier: requiredVerifier });
  if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0 || !input.bytes.length || input.bytes.length > input.maxBytes)
    return result("rejected");
  // Take a copy before the async digest so caller mutation cannot change what is scanned.
  const bytes = input.bytes.slice();
  const actual = await projectMediaDigest(bytes);
  if (actual !== version.digest) return result("rejected");
  if (!input.scanner || !requiredVerifier || !Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0)
    return result("unavailable");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(null); }, input.timeoutMs);
    });
    const checked = await Promise.race([input.scanner.verify(bytes, controller.signal), timeout]);
    if (!checked) return result("unavailable");
    if (checked.verifier !== requiredVerifier) return result("unavailable");
    if (checked.contentValid !== true || checked.clean !== true) return result("rejected");
    return { ...result("clean"), ...(checked.detectedMediaType ? { detectedMediaType: checked.detectedMediaType } : {}) };
  } catch {
    return result("unavailable");
  } finally {
    clearTimeout(timer);
  }
}
