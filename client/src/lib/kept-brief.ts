import { z } from "zod";
import { briefFieldsSchema, draftReferenceSchema, hasFields, normalizeFields } from "@shared/brief-draft";
import { boundsSchema, disciplineSchema } from "@shared/scene";

const metres = z.number().positive().max(10000).optional();
// #514: the brief typed on Scenes or in New scene, kept in this browser until it is used or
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
  /** The room size typed in New scene, any axis of which may be unknown. One that cannot be read costs no words. */
  size: z.object({ width: metres, depth: metres, height: metres }).optional().catch(undefined),
  /** The experience details typed with the text (#134). */
  fields: briefFieldsSchema.optional(),
  /** The saved draft this text belongs to: the version it continues (0 before one is known) and what that said. */
  base: z.object({ projectId: z.string(), version: z.number().int().min(0), parts: z.array(z.string()) }).optional(),
  /** Whether the brief was showing, so a reload brings back the same page. */
  open: z.boolean(),
  savedAt: z.string(),
});
export type KeptBrief = z.infer<typeof keptBriefSchema>;
/** What a form says in it: all but whether Scenes shows it and when it was kept. */
export type BriefContent = Omit<KeptBrief, "open" | "savedAt">;

const keyFor = (accountId: string) => `scenographist:brief:kept:${accountId}`;
const USED = "scenographist:kept-brief-used";
const WRITTEN = "scenographist:kept-brief-written";

/** Whether there is anything to keep. */
export const holdsWork = (one: BriefContent) => !!one.brief.trim() || one.references.length > 0 || hasFields(one.fields ?? {});
/** Everything it says, so two forms can tell whether they hold the same one. */
export const says = (one: BriefContent) => JSON.stringify([one.brief, one.discipline, one.references.map(({ ref }) => ref),
  one.projectId, one.newName, one.dimensions, one.size, Object.entries(normalizeFields(one.fields ?? {})).sort()]);
/** The project it stays with, if it has one; else it follows the most recent. */
export const ownProject = (one: BriefContent | null | undefined) => one?.projectId || one?.base?.projectId || "";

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
    if (holdsWork(kept)) localStorage.setItem(keyFor(accountId), JSON.stringify(kept));
    else localStorage.removeItem(keyFor(accountId));
    return true;
  } catch {
    return false;
  }
}

export interface WrittenBrief { kept: KeptBrief; was: BriefContent | null; ok: boolean }
/** Keep it and tell the other form on this page, also when this browser refused: Scenes under the New scene sheet shows the same brief. */
export function keepTypedBrief(accountId: string | null | undefined, kept: KeptBrief, was: BriefContent | null = null): boolean {
  if (!accountId) return false;
  const ok = keepBrief(accountId, kept);
  window.dispatchEvent(new CustomEvent(WRITTEN, { detail: { accountId, written: { kept, was, ok } } }));
  return ok;
}
export function onKeptBriefWritten(accountId: string | null | undefined, run: (written: WrittenBrief) => void) {
  const listener = (event: Event) => {
    const { detail } = event as CustomEvent<{ accountId: string; written: WrittenBrief }>;
    if (detail.accountId === accountId) run(detail.written);
  };
  window.addEventListener(WRITTEN, listener);
  return () => window.removeEventListener(WRITTEN, listener);
}

/** What is left of it once a scene holds the text: an image no scene received. The details, the size and the saved draft belong to the text and go with it. */
const leftOf = <T extends BriefContent>(one: T, referenceKeys: string[]): T => ({
  ...one, brief: "", references: one.references.filter(({ key }) => key && !referenceKeys.includes(key)),
  fields: undefined, dimensions: undefined, size: undefined, base: undefined,
});

/** A scene now holds this text, and these references: a kept brief of that text is done with; any other stays. */
export function keptBriefUsed(accountId: string | null | undefined, text: string | undefined, referenceKeys: string[] = []) {
  if (!accountId || !text?.trim()) return;
  const kept = readKeptBrief(accountId);
  if (kept?.brief === text) keepBrief(accountId, leftOf(kept, referenceKeys));
  window.dispatchEvent(new CustomEvent(USED, { detail: { accountId, text, referenceKeys } }));
}

/** A form still on the page follows what became of its text. */
export function onKeptBriefUsed(accountId: string | null | undefined, run: (text: string, left: (one: BriefContent) => BriefContent) => void) {
  const listener = (event: Event) => {
    const { detail } = event as CustomEvent<{ accountId: string; text: string; referenceKeys: string[] }>;
    if (detail.accountId === accountId) run(detail.text, (one) => leftOf(one, detail.referenceKeys));
  };
  window.addEventListener(USED, listener);
  return () => window.removeEventListener(USED, listener);
}

/** Another tab of this browser wrote or dropped this account's draft. */
export function onKeptBriefElsewhere(accountId: string | null | undefined, run: () => void) {
  const listener = (event: StorageEvent) => {
    if (accountId && (event.key === null || event.key === keyFor(accountId))) run();
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}
