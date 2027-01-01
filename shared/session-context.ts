/**
 * What one turn of a session may give a model (#1377): nine parts in a fixed
 * order, inside a token budget, and a manifest of what went in and what did
 * not. No storage and no model here. docs/session-context.md has the format.
 */
import { sha256Hex } from "./export/take-publication";
import { contradictions, established, type MemoryEntry } from "./project-memory";
import type { Session, SessionMessage, SessionPin, SessionRef } from "./sessions";

export const CONTEXT_FORMAT = "scenographist.session-context/v1";
export const CONTEXT_PARTS = ["rules", "memory", "pins", "ledger", "summary", "turns", "references", "evidence", "budget"] as const;
export type ContextPart = (typeof CONTEXT_PARTS)[number];

/** How tokens are counted. `exact` is false for an estimate, and the manifest says so. */
export interface TokenCounter { id: string; exact: boolean; count(text: string): number }
/** Until a model with its own tokenizer is chosen (#1379, #1410). Three bytes a token is on the careful side for English. */
export const ESTIMATE: TokenCounter = { id: "bytes-3", exact: false, count: (text) => Math.ceil(new TextEncoder().encode(text).byteLength / 3) };
export interface ContextBudget { maxInputTokens: number; maxOutputTokens: number; maxToolCalls: number }

/** What a reference names, as its owner sees it now. "not-found" is also the answer for someone else's. */
export interface ReferenceCard {
  ref: SessionRef;
  state: "current" | "changed" | "superseded" | "deleted" | "not-found";
  revision?: number;
  /** A few facts by name, already cut to size. */
  facts?: Record<string, unknown>;
}
/** A text from Knowledge that this person may use. Whoever reads it for them has checked that; `sha256` is of `text`. */
export interface KnowledgeEvidence { id: string; revision: string; sha256: string; text: string; use: "allowed" | "withheld" }
/** Written by a model, so it helps to follow the conversation and settles nothing. */
export interface SessionSummaryText { id: string; text: string; through: number }

export interface ContextInput {
  session: Pick<Session, "id" | "projectId" | "sceneId" | "generation" | "clearedThrough" | "usage">;
  rules: { id: string; text: string };
  memory: MemoryEntry[];
  pins: SessionPin[];
  /** The live entries, each as the exact text it was saved as. */
  ledger: string[];
  summary: SessionSummaryText | null;
  /** Oldest first. Those before the last Clear are never used, whoever passes them. */
  messages: SessionMessage[];
  references: ReferenceCard[];
  evidence: KnowledgeEvidence[];
  /** The message to answer. Null for a look at the context before anything is asked. */
  question: SessionMessage | null;
}

export type Trust = "rules" | "person" | "record" | "computed" | "model" | "source";
export interface ManifestItem { part: ContextPart; kind: string; id: string; trust: Trust; tokens: number; sha256: string }
export interface LeftOut { part: ContextPart; kind: string; id: string; reason: "budget" | "limit" | "use-withheld" | "digest" }
/** Ids, digests and counts only, so that it can be stored and shown without any of the text. */
export interface ContextManifest {
  format: typeof CONTEXT_FORMAT;
  sessionId: string; projectId: string; sceneId: string | null; generation: number; clearedThrough: number;
  counter: { id: string; exact: boolean };
  budget: ContextBudget;
  tokens: number;
  documents: { part: ContextPart; tokens: number; sha256: string }[];
  items: ManifestItem[];
  leftOut: LeftOut[];
  /** Accepted memory entries that contradict each other. The model sees all of them and is told so. */
  contradictions: string[][];
}
/** One part as text, with one JSON value a line. `kind` is the word for it in scenographist.model-service/v1. */
export interface ContextDocument { ref: string; part: ContextPart; kind: "instruction" | "transcript" | "catalogue"; mediaType: "text/plain"; text: string }

/** What must be there does not fit. Nothing is cut: the person has to remove something. */
export class ContextTooLarge extends Error {
  constructor(readonly needed: number, readonly budget: number, readonly parts: Partial<Record<ContextPart, number>>) { super("The protected context does not fit"); }
}

interface Line { part: ContextPart; kind: string; id: string; trust: Trust; text: string }
const KINDS: Record<ContextPart, ContextDocument["kind"]> = {
  rules: "instruction", memory: "catalogue", pins: "catalogue", ledger: "catalogue", summary: "catalogue", turns: "transcript", references: "catalogue", evidence: "catalogue", budget: "catalogue",
};
const line = (part: ContextPart, kind: string, id: string, trust: Trust, value: object): Line => ({ part, kind, id, trust, text: JSON.stringify({ id, trust, ...value }) });
const said = (m: SessionMessage) => line("turns", "message", m.id, m.role === "user" ? "person" : m.event ? "record" : "model", { seq: m.seq, role: m.role, text: m.text, refs: m.refs, event: m.event });

export async function buildContext(input: ContextInput, budget: ContextBudget, counter: TokenCounter): Promise<{ documents: ContextDocument[]; manifest: ContextManifest }> {
  const { session, question } = input, conflicts = contradictions(input.memory), leftOut: LeftOut[] = [];
  // Each line is counted with its line break.
  const cost = (l: Line) => counter.count(`${l.text}\n`);
  const kept: Line[] = [
    { part: "rules", kind: "rules", id: input.rules.id, trust: "rules", text: input.rules.text },
    ...established(input.memory).map((e) => line("memory", e.kind, e.id, "person", { kind: e.kind, topic: e.topic, text: e.text })),
    ...conflicts.map((ids, i) => line("memory", "contradiction", `contradiction-${i + 1}`, "computed", { contradicts: ids })),
    ...input.pins.map((p) => line("pins", "pin", p.id, "person", { text: p.text, message: p.message?.id ?? null })),
    ...input.ledger.map((text): Line => {
      const { id, kind } = JSON.parse(text) as { id: string; kind: string };
      return { part: "ledger", kind, id, trust: "record", text };
    }),
    line("budget", "budget", "budget", "computed", { ...budget, creditsUsed: session.usage.credits, turnsAnswered: session.usage.turns }),
    ...(question ? [said(question)] : []),
  ];
  let used = kept.reduce((n, l) => n + cost(l), 0);
  if (used > budget.maxInputTokens) {
    const parts: Partial<Record<ContextPart, number>> = {};
    for (const l of kept) parts[l.part] = (parts[l.part] ?? 0) + cost(l);
    throw new ContextTooLarge(used, budget.maxInputTokens, parts);
  }
  /** Adds a line if it fits below `limit`. A line goes in whole or not at all. */
  const add = (l: Line, limit = budget.maxInputTokens) => {
    const tokens = cost(l);
    if (used + tokens > limit) return false;
    used += tokens;
    kept.push(l);
    return true;
  };
  const offer = (l: Line, limit?: number) => { if (!add(l, limit)) leftOut.push({ part: l.part, kind: l.kind, id: l.id, reason: "budget" }); };

  for (const { ref, ...card } of input.references)
    offer(line("references", ref.kind, ref.sceneId && ref.kind !== "scene" ? `${ref.sceneId}/${ref.id}` : ref.id, "computed", { ref, ...card }));
  const { summary } = input;
  if (summary && summary.through > session.clearedThrough) offer(line("summary", "summary", summary.id, "model", { through: summary.through, text: summary.text }));
  // Texts may take a quarter of what is left, so that they never push the conversation out.
  const limit = used + Math.floor((budget.maxInputTokens - used) / 4);
  for (const e of input.evidence) {
    const reason = e.use !== "allowed" ? "use-withheld" : (await sha256Hex(e.text)) !== e.sha256 ? "digest" : null;
    if (reason) leftOut.push({ part: "evidence", kind: "knowledge", id: e.id, reason });
    else offer(line("evidence", "knowledge", e.id, "source", { revision: e.revision, sha256: e.sha256, text: e.text }), limit);
  }
  // The newest that fit, without a gap.
  const turns = input.messages.filter((m) => m.seq > session.clearedThrough && m.id !== question?.id).sort((a, b) => b.seq - a.seq);
  const fits = turns.findIndex((m) => !add(said(m)));
  if (fits >= 0) for (const m of turns.slice(fits)) leftOut.push({ part: "turns", kind: "message", id: m.id, reason: "budget" });

  const seq = new Map(input.messages.map((m) => [m.id, m.seq])), items: ManifestItem[] = [], documents: ContextDocument[] = [], sums: ContextManifest["documents"] = [];
  for (const part of CONTEXT_PARTS) {
    const lines = kept.filter((l) => l.part === part);
    if (!lines.length) continue;
    // The question comes last.
    if (part === "turns") lines.sort((a, b) => (a.id === question?.id ? 1 : b.id === question?.id ? -1 : seq.get(a.id)! - seq.get(b.id)!));
    for (const l of lines) items.push({ part, kind: l.kind, id: l.id, trust: l.trust, tokens: cost(l), sha256: await sha256Hex(l.text) });
    const text = lines.map((l) => `${l.text}\n`).join("");
    documents.push({ ref: `session-${part}`, part, kind: KINDS[part], mediaType: "text/plain", text });
    sums.push({ part, tokens: lines.reduce((n, l) => n + cost(l), 0), sha256: await sha256Hex(text) });
  }
  // A tokenizer can count a whole text higher than its lines.
  const whole = documents.reduce((n, d) => n + counter.count(d.text), 0);
  if (whole > budget.maxInputTokens) throw new ContextTooLarge(whole, budget.maxInputTokens, {});
  return {
    documents,
    manifest: {
      format: CONTEXT_FORMAT, sessionId: session.id, projectId: session.projectId, sceneId: session.sceneId, generation: session.generation, clearedThrough: session.clearedThrough,
      counter: { id: counter.id, exact: counter.exact }, budget, tokens: Math.max(used, whole), documents: sums, items, leftOut, contradictions: conflicts,
    },
  };
}
