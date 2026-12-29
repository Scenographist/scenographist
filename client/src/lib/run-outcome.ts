import { refusalDetails } from "./request-reason";

/** One part of a run that did not start, as the server names it. */
export interface NotStarted {
  objectName: string;
  reason: string;
  /** Nobody could check it, so it may have started. */
  unknown?: true;
}

/** What a run of several requests did, part by part. */
export function runOutcome({ started, already = [], notStarted }: { started: string[]; already?: string[]; notStarted: NotStarted[] }): string {
  const reasons = (parts: NotStarted[]) => parts.map((p) => `${p.objectName} (${p.reason.replace(/\.$/, "")})`).join(", ");
  const refused = notStarted.filter((p) => !p.unknown), unknown = notStarted.filter((p) => p.unknown);
  return [
    `Started: ${started.join(", ") || "nothing new"}.`,
    already.length ? `Already asked for, and not paid again: ${already.join(", ")}.` : "",
    refused.length ? `Not started: ${reasons(refused)}.` : "",
    unknown.length ? `Not known: ${reasons(unknown)}.` : "",
  ].filter(Boolean).join(" ");
}

export interface ShownPrice {
  credits: number;
  provider: string;
}

/** The prices that hold now, when the server refused because they are not the ones shown. */
export function changedPrices(error: unknown): ShownPrice[] | null {
  const details = refusalDetails(error);
  return details?.reason === "price_changed" && Array.isArray(details.prices) ? (details.prices as ShownPrice[]) : null;
}
