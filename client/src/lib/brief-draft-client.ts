/**
 * #134: the browser side of the brief draft contract (docs/brief-drafts.md).
 * No UI: the First project screens wait on design sign-off. A save keeps one
 * mutation id across its retries, so a retry after a lost response is applied
 * once; a newer draft from another tab comes back as a conflict, never
 * silently overwritten.
 */
import type { BriefDraft, PutBriefDraft } from "@shared/brief-draft";

export type DraftContent = Omit<PutBriefDraft, "baseVersion" | "mutationId">;

export type SaveResult =
  | { kind: "saved"; draft: BriefDraft; replayed: boolean }
  /** Another tab saved or discarded first; `current` is what the server holds. */
  | { kind: "conflict"; current: BriefDraft | null }
  /** The outcome is unknown (network loss, 5xx); retry with the same `mutationId`. */
  | { kind: "uncertain"; mutationId: string; error: string }
  | { kind: "refused"; status: number; error: string };

const url = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/brief-draft`;

export const newMutationId = () => `mut-${crypto.randomUUID()}`;

export async function loadBriefDraft(projectId: string, fetcher: typeof fetch = fetch): Promise<BriefDraft | null> {
  const res = await fetcher(url(projectId), { credentials: "include", cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Could not load the draft (${res.status})`);
  return (await res.json()) as BriefDraft;
}

/**
 * Save `content` over `baseVersion` (0 for a new draft). Pass the same
 * `mutationId` when retrying an uncertain save.
 */
export async function saveBriefDraft(
  projectId: string,
  baseVersion: number,
  content: DraftContent,
  mutationId: string = newMutationId(),
  fetcher: typeof fetch = fetch,
): Promise<SaveResult> {
  return send(url(projectId), "PUT", { ...content, baseVersion, mutationId }, fetcher);
}

/**
 * Settle two conflicting sources: confirm `keep` and dismiss `drop` in one
 * write (#551). The scene is not changed. Retry an uncertain result with the
 * same `mutationId`.
 */
export async function resolveReferenceConflict(
  projectId: string,
  baseVersion: number,
  decision: { keep: string; drop: string; rationale: string },
  mutationId: string = crypto.randomUUID(),
  fetcher: typeof fetch = fetch,
): Promise<SaveResult> {
  return send(`${url(projectId)}/assertions`, "POST", { baseVersion, mutationId, change: { kind: "resolve", ...decision } }, fetcher);
}

async function send(
  path: string, method: "PUT" | "POST", body: { mutationId: string } & Record<string, unknown>, fetcher: typeof fetch,
): Promise<SaveResult> {
  const { mutationId } = body;
  let res: Response;
  try {
    res = await fetcher(path, {
      method,
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (e) {
    return { kind: "uncertain", mutationId, error: e instanceof Error ? e.message : "Network error" };
  }
  const data = (await res.json().catch(() => null)) as any;
  if (res.ok && data?.draft) return { kind: "saved", draft: data.draft, replayed: !!data.replayed };
  // A 409 about the sources themselves carries no draft; only a version conflict does.
  if (res.status === 409 && (method === "PUT" || data?.details?.draft)) return { kind: "conflict", current: data?.details?.draft ?? null };
  if (res.ok || res.status >= 500) return { kind: "uncertain", mutationId, error: data?.error ?? `HTTP ${res.status}` };
  return { kind: "refused", status: res.status, error: data?.error ?? `HTTP ${res.status}` };
}

/** Discard the draft at `version`; true when it is gone, false on a conflict. */
export async function discardBriefDraft(projectId: string, version: number, fetcher: typeof fetch = fetch) {
  const res = await fetcher(`${url(projectId)}?version=${version}`, { method: "DELETE", credentials: "include" });
  if (res.status === 204) return true;
  if (res.status === 409) return false;
  throw new Error(`Could not discard the draft (${res.status})`);
}
