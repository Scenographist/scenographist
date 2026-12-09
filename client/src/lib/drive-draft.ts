/**
 * #146: add an imported Drive file to a project's brief draft through the
 * #134 compare-and-set client (docs/brief-drafts.md). There is one writer path:
 * load the draft, append the reference, save over the loaded version. When
 * another tab saved first, reload and append again, so neither edit is lost.
 * The reference is passed exactly as the import returned it, { kind: "file",
 * fileId }: the draft schema is strict.
 *
 * Not used by any screen yet: the Drive connector is off (DRIVE_IMPORT_ENABLED).
 */
import { MAX_DRAFT_REFERENCES, type BriefDraft, type DraftReference } from "@shared/brief-draft";
import { loadBriefDraft, newMutationId, saveBriefDraft, type DraftContent } from "./brief-draft-client";

export type AttachResult =
  | { kind: "saved"; draft: BriefDraft }
  /** The draft already holds this reference; nothing was written. */
  | { kind: "already"; draft: BriefDraft }
  | { kind: "full"; draft: BriefDraft }
  /** The server refused the reference (e.g. a document: drafts take images only). */
  | { kind: "refused"; status: number; error: string }
  /** Still conflicting, or the outcome stayed unknown, after `attempts` tries. */
  | { kind: "gave-up"; reason: "conflict" | "uncertain" };

const sameRef = (a: DraftReference, b: DraftReference) =>
  a.kind === b.kind && (a.kind === "file" ? a.fileId === (b as typeof a).fileId : a.key === (b as typeof a).key);

function contentWith(draft: BriefDraft | null, ref: DraftReference): DraftContent {
  return {
    brief: draft?.brief ?? "",
    discipline: draft?.discipline ?? null,
    references: [...(draft?.references.map((r) => r.ref) ?? []), ref],
    fields: draft?.fields ?? {},
    ...(draft?.fixedDimensions ? { fixedDimensions: draft.fixedDimensions } : {}),
  };
}

export async function attachToDraft(
  projectId: string,
  ref: DraftReference,
  fetcher: typeof fetch = fetch,
  attempts = 3,
): Promise<AttachResult> {
  let last: "conflict" | "uncertain" = "conflict";
  for (let i = 0; i < attempts; i++) {
    const draft = await loadBriefDraft(projectId, fetcher);
    if (draft?.references.some((r) => sameRef(r.ref, ref))) return { kind: "already", draft };
    if (draft && draft.references.length >= MAX_DRAFT_REFERENCES) return { kind: "full", draft };
    const content = contentWith(draft, ref);
    const mutationId = newMutationId();
    let result = await saveBriefDraft(projectId, draft?.version ?? 0, content, mutationId, fetcher);
    // An unknown outcome is retried once with the same mutation: applied at most once.
    if (result.kind === "uncertain") result = await saveBriefDraft(projectId, draft?.version ?? 0, content, mutationId, fetcher);
    if (result.kind === "saved") return { kind: "saved", draft: result.draft };
    if (result.kind === "refused") return result;
    last = result.kind;
  }
  return { kind: "gave-up", reason: last };
}
