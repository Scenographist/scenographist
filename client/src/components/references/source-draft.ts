import { useEffect, useState } from "react";
import type { Region } from "./sheet";
import type { Correction, NewStatement, UseDecision } from "./use-evidence";

/** A new statement or a correction while it is being written. Numbers stay as typed. */
export interface StatementDraft {
  text: string;
  role: "" | "dimension" | "palette" | "context";
  axis: "" | "width" | "depth" | "height";
  size: string;
  /** `none`: the drawing names no unit. */
  unit: string;
  description: string;
  about: string;
  page: string;
  /** Percentages of the page, from its left and top edges. */
  left: string; top: string; right: string; bottom: string;
  /** The file the place was marked in. A newer version needs another look. */
  fileId: string;
  /** Only for a correction: the reason, and the revision of the statement it was started from. */
  rationale: string;
  base: number;
  touched?: boolean;
  /** Sent, and not yet acknowledged. The same words and operation id go again, so nothing is saved twice. */
  sent?: { add: NewStatement } | { correct: Correction };
}
/** A reason to confirm or dismiss, with the revision and the version that were looked at. */
export interface ReasonDraft { rationale: string; base: number; version: number }
export interface UseDraft { purpose: string; audience: string; venue: string; outcome: UseDecision["outcome"]; until: string; note: string }

export interface SourceDrafts {
  add?: StatementDraft;
  use?: UseDraft;
  correct: Record<string, StatementDraft>;
  confirm: Record<string, ReasonDraft>;
  dismiss: Record<string, ReasonDraft>;
}
const NONE: SourceDrafts = { correct: {}, confirm: {}, dismiss: {} };
const written = (draft?: StatementDraft) => !!draft && !!(draft.touched || draft.sent);
/** Somebody typed in it, so it is not to be lost. */
export const isKept = (draft: StatementDraft | ReasonDraft) => ("text" in draft ? written(draft) : !!draft.rationale.trim());
const holds = ({ add, use, correct, confirm, dismiss }: SourceDrafts) => written(add) || !!(use && (use.audience || use.venue || use.note).trim())
  || [correct, confirm, dismiss].some((all) => Object.values(all).some(isKept));

// Under the account that wrote it, so another one signed in on this device never reads it.
const keyFor = (account: string, sourceId: string) => `scenographist:source-draft:${account}:${sourceId}`;

export function readSourceDrafts(account: string, sourceId: string): SourceDrafts {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(keyFor(account, sourceId)) ?? "null") as Partial<SourceDrafts> | null;
    return kept && typeof kept === "object" ? { ...NONE, ...kept } : NONE;
  } catch {
    return NONE;
  }
}
function keep(account: string, sourceId: string, drafts: SourceDrafts) {
  try {
    if (holds(drafts)) window.sessionStorage.setItem(keyFor(account, sourceId), JSON.stringify(drafts));
    else window.sessionStorage.removeItem(keyFor(account, sourceId));
  } catch {
    // Storage unavailable: the text is still on the page, and leaving warns.
  }
}

/** The reference is gone, and what was typed about it was given up with it. */
export const forgetSourceDrafts = (account: string, sourceId: string) => keep(account, sourceId, NONE);

/** What is typed about one reference. Kept for this tab, so a reload, a sign-in or a look at another page loses none of it. */
export function useSourceDrafts(account: string, sourceId: string) {
  const [drafts, setDrafts] = useState(() => readSourceDrafts(account, sourceId));
  useEffect(() => keep(account, sourceId, drafts), [account, sourceId, drafts]);
  // Closing the tab does lose it.
  const held = holds(drafts);
  useEffect(() => {
    if (!held) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [held]);
  return { drafts, change: setDrafts, held };
}

const percentText = (part: number) => String(Number((part * 100).toFixed(4)));
export const placeText = (region: Region) =>
  ({ left: percentText(region.left), top: percentText(region.top), right: percentText(region.right), bottom: percentText(region.bottom) });
const part = (text: string) => /^\d{1,3}(\.\d+)?$/.test(text.trim()) && Number(text) <= 100 ? Number((Number(text) / 100).toFixed(6)) : null;
/** Every text still being written, for a page that can no longer take it. */
export const typedTexts = ({ add, use, correct, confirm, dismiss }: SourceDrafts) =>
  [add, ...Object.values(correct)].flatMap((draft) => (written(draft) ? [draft!.text, draft!.rationale] : []))
    .concat(use?.note ?? "", ...[confirm, dismiss].flatMap((all) => Object.values(all).map((one) => one.rationale))).filter((text) => text.trim());

/** The four typed percentages as a place, or null while they are not one. */
export function regionOf(draft: Pick<StatementDraft, "left" | "top" | "right" | "bottom">): Region | null {
  const [left, top, right, bottom] = [draft.left, draft.top, draft.right, draft.bottom].map(part);
  return left === null || top === null || right === null || bottom === null || right <= left || bottom <= top ? null : { left, top, right, bottom };
}
