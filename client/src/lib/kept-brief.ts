import { z } from "zod";
import { briefFieldsSchema, draftReferenceSchema, hasFields } from "@shared/brief-draft";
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
  /** The project picked by hand; empty follows the saved draft it belongs to, else the most recent one. */
  projectId: z.string(),
  newName: z.string().nullable(),
  dimensions: z.object({ projectId: z.string(), dimensions: boundsSchema.optional() }).optional(),
  /** The experience details typed with the text (#134). */
  fields: briefFieldsSchema.optional(),
  /** The saved draft this text belongs to: the version it continues (0 before one is known) and what that said. */
  base: z.object({ projectId: z.string(), version: z.number().int().min(0), parts: z.array(z.string()) }).optional(),
  /** Whether the brief was showing, so a reload brings back the same page. */
  open: z.boolean(),
  savedAt: z.string(),
});
export type KeptBrief = z.infer<typeof keptBriefSchema>;

const keyFor = (accountId: string) => `scenographist:brief:kept:${accountId}`;
const CHANGED = "scenographist:kept-brief-changed";
interface KeptBriefChange {
  /** The text it was. */
  from: string;
  /** The text it is now; empty once a scene holds it. */
  to: string;
  /** The reference images that went with it. */
  referenceKeys: string[];
}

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
    if (kept.brief.trim() || kept.references.length || hasFields(kept.fields ?? {})) localStorage.setItem(keyFor(accountId), JSON.stringify(kept));
    else localStorage.removeItem(keyFor(accountId));
    return true;
  } catch {
    return false;
  }
}

/** Words typed in the New scene sheet, kept where there was no draft. An empty composer under the sheet shows them. */
export function keepTypedBrief(accountId: string | null | undefined, kept: KeptBrief): boolean {
  if (!accountId || !keepBrief(accountId, kept)) return false;
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: { accountId, change: { from: "", to: kept.brief, referenceKeys: [] } } }));
  return true;
}

/** The references a change leaves behind: an image no scene received is not dropped with the text. */
const left = <T extends { key: string | null }>(references: T[], change: KeptBriefChange) =>
  change.to ? references : references.filter(({ key }) => key && !change.referenceKeys.includes(key));

function changeKept(accountId: string | null | undefined, change: KeptBriefChange) {
  if (!accountId || !change.from.trim()) return;
  const kept = readKeptBrief(accountId);
  // The details, the size and the saved draft belong to the text: they go with it.
  if (kept && kept.brief === change.from) keepBrief(accountId, { ...kept, brief: change.to, references: left(kept.references, change),
    ...(change.to ? {} : { fields: undefined, dimensions: undefined, base: undefined }) });
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: { accountId, change } }));
}

/** The sheet sends an edited text: the kept brief follows it, so both name one
 * text also after a reload, and a refusal does not lose the edit. */
export function keptBriefSent(accountId: string | null | undefined, from: string | undefined, to: string) {
  if (from !== undefined && to.trim() && from !== to) changeKept(accountId, { from, to, referenceKeys: [] });
}

/** A scene now holds this text, and these references: a kept brief of that text is done with; any other stays. */
export function keptBriefUsed(accountId: string | null | undefined, text: string | undefined, referenceKeys: string[] = []) {
  changeKept(accountId, { from: text ?? "", to: "", referenceKeys });
}

/** The composer still on the page follows what became of its text. */
export function onKeptBriefChanged(accountId: string | null | undefined, run: (matches: (text: string) => boolean, to: string, left: <T extends { key: string | null }>(references: T[]) => T[]) => void) {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ accountId: string; change: KeptBriefChange }>).detail;
    if (detail.accountId === accountId) run((text) => text === detail.change.from, detail.change.to, (references) => left(references, detail.change));
  };
  window.addEventListener(CHANGED, listener);
  return () => window.removeEventListener(CHANGED, listener);
}

/** Another tab of this browser wrote or dropped this account's draft. */
export function onKeptBriefElsewhere(accountId: string | null | undefined, run: () => void) {
  const listener = (event: StorageEvent) => {
    if (accountId && (event.key === null || event.key === keyFor(accountId))) run();
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}
