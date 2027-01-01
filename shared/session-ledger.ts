/**
 * What a session must never lose or reword (#1381): prices, approvals, credits,
 * refusals, locks and rights. Only the server adds to it, and nothing in it is
 * changed or removed. A summary, a message or a file has no way in, so whatever
 * one of them says is approved is not. docs/sessions.md, "The ledger".
 */
import { z } from "zod";
import { sessionRef } from "./sessions";

const id = z.string().min(1).max(100).regex(/^[\w-]+$/), time = z.string().datetime();
const credits = z.number().nonnegative(), digest = z.string().regex(/^[0-9a-f]{64}$/), revision = z.number().int().nonnegative();
const base = { id, at: time };

export const ledgerEntry = z.discriminatedUnion("kind", [
  /** `digest` is of exactly what was priced, for this revision of the scene. */
  z.object({ ...base, kind: z.literal("quote"), digest, credits, sceneId: id, revision, expiresAt: time }).strict(),
  /** The person's yes to one quote. It can be used once. */
  z.object({ ...base, kind: z.literal("approval"), quoteId: id, digest, credits }).strict(),
  z.object({ ...base, kind: z.literal("used"), approvalId: id, operationId: id }).strict(),
  /** `reservationId` names the row in the credit tables, which decide. */
  z.object({ ...base, kind: z.literal("reservation"), reservationId: id, credits }).strict(),
  z.object({ ...base, kind: z.literal("settlement"), reservationId: id, outcome: z.enum(["settled", "released"]), credits }).strict(),
  z.object({ ...base, kind: z.literal("refusal"), code: id, operationId: id.nullable() }).strict(),
  /** `objectId` null is the lock on the scene's whole structure. */
  z.object({ ...base, kind: z.literal("lock"), sceneId: id, objectId: z.string().min(1).max(100).nullable(), locked: z.boolean() }).strict(),
  z.object({ ...base, kind: z.literal("rights"), ref: sessionRef, basis: z.enum(["own", "licensed", "public-domain", "unknown"]) }).strict(),
  z.object({ ...base, kind: z.literal("plan"), plan: id, credits }).strict(),
]);
export type LedgerEntry = z.infer<typeof ledgerEntry>;
type Kind<K extends LedgerEntry["kind"]> = Extract<LedgerEntry, { kind: K }>;

/** Prices and credits belong to the session they were given in, so a copy starts without them. */
export const FORKED: ReadonlySet<LedgerEntry["kind"]> = new Set<LedgerEntry["kind"]>(["refusal", "lock", "rights", "plan"]);

/** The entries that still hold at `now`, in the order they were added. */
export function liveEntries(entries: readonly LedgerEntry[], now: number): LedgerEntry[] {
  const of = <K extends LedgerEntry["kind"]>(kind: K) => entries.filter((e): e is Kind<K> => e.kind === kind);
  const used = new Set(of("used").map((e) => e.approvalId)), settled = new Set(of("settlement").map((e) => e.reservationId));
  const answered = new Set(of("approval").filter((a) => used.has(a.id)).map((a) => a.quoteId));
  const open = new Map(of("quote").filter((q) => Date.parse(q.expiresAt) > now && !answered.has(q.id)).map((q) => [q.id, q]));
  /** What an entry says something about. Only the last word on it holds. */
  const about = (e: LedgerEntry) => (e.kind === "lock" ? JSON.stringify([e.kind, e.sceneId, e.objectId])
    : e.kind === "rights" ? JSON.stringify([e.kind, e.ref.kind, e.ref.sceneId ?? null, e.ref.id]) : e.kind === "plan" ? e.kind : null);
  const last = new Map(entries.map((e) => [about(e), e]));
  return entries.filter((e) => {
    switch (e.kind) {
      case "quote": return open.has(e.id);
      case "approval": return approves(open.get(e.quoteId), e);
      case "reservation": return !settled.has(e.reservationId);
      case "used": case "settlement": return false;
      case "refusal": return true;
      case "lock": return e.locked && last.get(about(e)) === e;
      default: return last.get(about(e)) === e;
    }
  });
}
const approves = (quote: Kind<"quote"> | undefined, approval: Kind<"approval">) => !!quote && quote.digest === approval.digest && quote.credits === approval.credits;

/** The live approval for exactly this work, or null. The caller still checks the price and the credits as they are now. */
export function usableApproval(entries: readonly LedgerEntry[], want: { approvalId: string; digest: string; revision: number }, now: number): Kind<"approval"> | null {
  const live = liveEntries(entries, now), approval = live.find((e): e is Kind<"approval"> => e.kind === "approval" && e.id === want.approvalId);
  const quote = live.find((e): e is Kind<"quote"> => e.kind === "quote" && e.id === approval?.quoteId);
  return approval && approval.digest === want.digest && quote?.revision === want.revision ? approval : null;
}
