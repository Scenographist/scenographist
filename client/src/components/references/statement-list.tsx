import type { ReactNode } from "react";
import type { EvidenceItem, EvidenceSourceDetail } from "@shared/project-evidence";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { claimOf, day, placeOf, whyNotConfirm } from "./statement-words";

/** The newest statement that took this one's place, when it was corrected. */
export function replacementOf(item: EvidenceItem, items: EvidenceItem[]): EvidenceItem | undefined {
  let last: EvidenceItem | undefined;
  for (let next = items.find((one) => one.corrects === item.id); next; next = items.find((one) => one.corrects === next!.id)) last = next;
  return last;
}
export function stateOfItem(item: EvidenceItem, replacement?: EvidenceItem): { text: string; warn?: boolean } {
  if (replacement) return { text: `Corrected: “${replacement.text}” took its place` };
  switch (item.status) {
    case "confirmed": return { text: `Confirmed by you, ${day(item.updatedAt)}` };
    case "needs-review": return { text: `To check again: read in version ${item.version}`, warn: true };
    case "dismissed": return { text: `Dismissed by you, ${day(item.updatedAt)}` };
    default: return { text: "Not confirmed yet", warn: true };
  }
}

export type ItemAction = "confirm" | "correct" | "dismiss";
export const actionId = (action: ItemAction | "show", itemId: string) => `${action}-${itemId}`;
const LABELS: Record<ItemAction, string> = { confirm: "Confirm", correct: "Correct", dismiss: "Dismiss" };
/** What can still be decided about a statement. One that was corrected is history. */
export function actionsOf(item: EvidenceItem, items: EvidenceItem[], source: EvidenceSourceDetail): ItemAction[] {
  if (replacementOf(item, items)) return [];
  return [...(item.status !== "confirmed" && !whyNotConfirm(item, source) ? ["confirm" as const] : []), "correct", ...(item.status !== "dismissed" ? ["dismiss" as const] : [])];
}

export function StatementRow({ item, items, source, shown, note, onShow, onAct }: {
  item: EvidenceItem; items: EvidenceItem[]; source: EvidenceSourceDetail; shown: boolean; /** What else is to be said about it. */ note?: ReactNode; onShow: () => void; onAct: (action: ItemAction) => void;
}) {
  const replacement = replacementOf(item, items), state = stateOfItem(item, replacement), blocked = whyNotConfirm(item, source);
  const undecided = !replacement && item.status !== "confirmed" && item.status !== "dismissed";
  return (
    <li data-testid={`statement-${item.id}`} className={cn("rounded-md border bg-card text-sm", shown && "border-primary")}>
      <button type="button" id={actionId("show", item.id)} aria-pressed={shown} onClick={onShow}
        className="block w-full space-y-1 break-words rounded-md px-4 py-3 text-left leading-relaxed hover-elevate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="block">{item.text}</span>
        <span className="block text-xs text-muted-foreground">{claimOf(item)} · about {item.decision.outputIds.join(", ")}</span>
        <span className="block text-xs"><span className={state.warn ? "text-amber-700 dark:text-amber-400" : undefined}>{state.text}</span>
          <span className="text-muted-foreground"> · {placeOf(item.decision.locator)}{item.version === source.version ? "" : `, version ${item.version}`}</span></span>
        {item.rationale && <span className="block text-xs text-muted-foreground">Reason: {item.rationale}</span>}
      </button>
      {undecided && blocked && <p className="px-4 pb-2 text-xs">{blocked}</p>}
      {note}
      {!replacement && <div className="flex flex-wrap gap-x-1 px-2 pb-1">
        {actionsOf(item, items, source).map((action) => <Button key={action} type="button" variant="ghost" id={actionId(action, item.id)} className="min-h-11 px-2 underline underline-offset-4"
          aria-label={`${LABELS[action]}: ${item.text}`} onClick={() => onAct(action)}>{LABELS[action]}</Button>)}
      </div>}
    </li>
  );
}
