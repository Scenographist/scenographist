/**
 * What a session's turn may read from a project's Knowledge (#1424, #1377). It is
 * the reader that `assembleContext` takes as `evidence`, and nothing calls it yet.
 *
 * Only confirmed statements of sources that their owner approved for exactly one
 * use come back, each with its source, version and place. A size keeps the unit
 * and scale of its drawing. It is somebody's reading and no measurement of a scene.
 */
import type { Env } from "../env";
import { sha256Hex } from "../../shared/export/take-publication";
import type { EvidenceItem, EvidenceSearch, EvidenceUse } from "../../shared/project-evidence";
import { findEvidence } from "./project-evidence";

/** As `KnowledgeEvidence` in shared/session-context.ts, which isn't merged yet. */
export interface KnowledgeText { id: string; revision: string; sha256: string; text: string; use: "allowed" | "withheld" }

/** The longest words of a question. Short ones say little about a subject, in any language. */
const wordsOf = (question: string) => [...new Set(question.match(/[\p{L}\p{N}]{4,}/gu) ?? [])].sort((a, b) => b.length - a.length).slice(0, 8);

const percent = (n: number) => `${Number((n * 100).toFixed(1))}%`;
function place(locator: EvidenceItem["decision"]["locator"]): string {
  if (locator.kind === "glb") return locator.node === undefined ? "the model" : `part ${locator.node} of the model`;
  if (locator.kind === "brief-text") return `characters ${locator.start} to ${locator.end}`;
  const { left, top, right, bottom } = locator.region;
  return `${locator.kind === "pdf" ? `page ${locator.page}` : "the image"}, from ${percent(left)} ${percent(top)} to ${percent(right)} ${percent(bottom)}`;
}
const plain = (n: number) => String(Number(n.toPrecision(12)));

/** Null for a size that has no scale. It can't be confirmed, so it should never arrive. */
export function evidenceText({ item, citation }: EvidenceSearch["results"][number], disputed: boolean): string | null {
  const { intent, outputIds, locator, confidence } = item.decision, about = outputIds.join(", ");
  const from = `Source: ${JSON.stringify(citation.sourceName)}, version ${citation.version}, ${place(locator)}.`;
  if (intent.role !== "dimension") return `${item.text}\n${intent.description}\nAbout: ${about}. ${from}`;
  if (intent.metresPerUnit === null || locator.kind === "image") return null;
  return [
    item.text,
    `Stated ${intent.axis} of ${about}: ${plain(intent.metres)} m (${plain(intent.metres / intent.metresPerUnit)} in the drawing's unit, 1 unit = ${plain(intent.metresPerUnit)} m). ${from}`,
    `A person confirmed this reading (${confidence}). It is not a measurement of the scene or the venue.`,
    ...(disputed ? ["Another statement in this project gives a different size. Ask which one holds before using it."] : []),
  ].join("\n");
}

/**
 * A reader for one use, such as planning for the design team in one venue. The use has no default: the owner approved
 * exact uses, and nobody may guess one. With `chatId` only the sources that this conversation chose are read.
 */
export function knowledgeReader(env: Env, { use, chatId }: { use: EvidenceUse; chatId?: string }) {
  return async (ownerId: string, { projectId, question }: { projectId: string; question: string }): Promise<KnowledgeText[]> => {
    const scope = { userId: ownerId, projectId };
    const [found, own] = await Promise.all([findEvidence(env, scope, { near: wordsOf(question), chatId, use }), findEvidence(env, scope, {})]);
    // For a use, the search compares only what is approved. The owner's own view also knows of a suggestion that disagrees.
    const disputed = new Set([...found.conflicts, ...own.conflicts].flatMap((c) => c.evidence));
    const texts = found.results.flatMap((r) => {
      const text = evidenceText(r, disputed.has(r.item.id));
      return text !== null && r.citation.state === "current" ? [{ id: r.item.id, revision: `${r.item.version}.${r.item.revision}`, text }] : [];
    });
    return Promise.all(texts.map(async (t) => ({ ...t, sha256: await sha256Hex(t.text), use: "allowed" as const })));
  };
}
