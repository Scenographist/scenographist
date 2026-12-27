import { deterministicBreakdown } from "@shared/deterministic-breakdown";
import { checkBrief, type BriefCheck } from "./brief-check";
import type { StartedList } from "./use-parts-draft";

/** What the review step offers. The first of a list is its main button. */
export type ReviewAction = "retry" | "open" | "another" | "listed" | "checking" | "paid" | "manual";

/** Whether every line lists a part with its size; if lines try to and one cannot be read, the server's own sentence, with its line number. */
export function readListed(brief: string): { listed: boolean; problem: string | null } {
  if (!/\|.*\|/.test(brief)) return { listed: false, problem: null };
  try {
    deterministicBreakdown(brief);
    return { listed: true, problem: null };
  } catch (e) {
    return { listed: false, problem: e instanceof Error ? e.message : "The listed lines cannot be read." };
  }
}

/** The brief checks that did not pass. They are about prose: a list of parts with sizes needs none. */
export const missingWords = (brief: string, listed: boolean): BriefCheck[] => listed ? [] : checkBrief(brief).filter((check) => !check.ok);

export function reviewActions({ unanswered, started, listed, paid, checking = false, longEnough }: {
  /** A free list was asked for and no answer came: it may exist, so only the same request is offered. */
  unanswered: boolean;
  started: StartedList | null;
  listed: boolean;
  /** A model is available and the server gave its price. Nothing else offers the paid reading. */
  paid: boolean;
  /** Not known yet whether it can be offered. Its place as the main button is held, so that no free button there turns into it. */
  checking?: boolean;
  longEnough: boolean;
}): ReviewAction[] {
  if (unanswered) return ["retry"];
  // Another list takes the started one's place, so that is asked for first.
  if (started === "same") return ["open", "another"];
  if (started === "other") return ["another", "open"];
  if (started === "reading") return ["open"];
  return [
    ...(listed ? ["listed" as const] : []),
    ...(paid && longEnough ? ["paid" as const] : checking && longEnough && !listed ? ["checking" as const] : []),
    "manual",
    // Too short to be read: it stays in sight, off, with the reason.
    ...(paid && !longEnough ? ["paid" as const] : []),
  ];
}
