import { z } from "zod";
import { draftReferenceSchema } from "@shared/brief-draft";
import { boundsSchema, disciplineSchema } from "@shared/scene";

// #514: the brief typed on Scenes, kept in this browser until it is used or
// cleared. One per account, under that account's own key, so another account
// on this device never reads it. It is not sent anywhere: the draft saved with
// a project (docs/brief-drafts.md) stays the way to reach other devices.
const keptBriefSchema = z.object({
  brief: z.string(),
  discipline: disciplineSchema,
  references: z.array(z.object({
    key: z.string().nullable(),
    name: z.string(),
    ref: draftReferenceSchema,
    projectId: z.string().optional(),
  })),
  /** The project picked by hand; empty follows the most recent one. */
  projectId: z.string(),
  newName: z.string().nullable(),
  dimensions: z.object({ projectId: z.string(), dimensions: boundsSchema.optional() }).optional(),
  /** Whether the brief was showing, so a reload brings back the same page. */
  open: z.boolean(),
  savedAt: z.string(),
});
export type KeptBrief = z.infer<typeof keptBriefSchema>;

const keyFor = (accountId: string) => `scenographist:brief:kept:${accountId}`;
const USED = "scenographist:kept-brief-used";

export function readKeptBrief(accountId: string | null | undefined): KeptBrief | null {
  if (!accountId) return null;
  try {
    return keptBriefSchema.parse(JSON.parse(localStorage.getItem(keyFor(accountId)) ?? "null"));
  } catch {
    return null;
  }
}

/** Keep it, or drop it when there is nothing to keep. False when this browser refused. */
export function keepBrief(accountId: string | null | undefined, kept: KeptBrief): boolean {
  if (!accountId) return false;
  try {
    if (kept.brief.trim() || kept.references.length) localStorage.setItem(keyFor(accountId), JSON.stringify(kept));
    else localStorage.removeItem(keyFor(accountId));
    return true;
  } catch {
    return false;
  }
}

/** A scene now holds these texts: a kept brief that is one of them is done with; any other stays. */
export function keptBriefUsed(accountId: string | null | undefined, ...texts: (string | undefined)[]) {
  const used = texts.filter((text): text is string => !!text?.trim());
  if (!accountId || !used.length) return;
  try {
    if (used.includes(readKeptBrief(accountId)?.brief ?? "")) localStorage.removeItem(keyFor(accountId));
  } catch { /* nothing was kept */ }
  window.dispatchEvent(new CustomEvent(USED, { detail: { accountId, used } }));
}

/** The composer still on the page empties when its text was used. */
export function onKeptBriefUsed(accountId: string | null | undefined, run: (used: string[]) => void) {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ accountId: string; used: string[] }>).detail;
    if (detail.accountId === accountId) run(detail.used);
  };
  window.addEventListener(USED, listener);
  return () => window.removeEventListener(USED, listener);
}
