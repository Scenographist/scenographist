import { useId, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface ConflictSide { id: string; title: ReactNode; children: ReactNode }

/** Two statements that disagree, side by side, and what can be decided about them. The saved brief and Knowledge both show it (#551). */
export function ConflictPair({ sides, decision, roomy }: {
  sides: ConflictSide[];
  /** Absent once there is nothing left to decide. */
  decision?: { reason: string; onReason: (reason: string) => void; disabled?: boolean; readOnly?: boolean; buttons: ReactNode; note: ReactNode };
  /** On a page of its own, with controls large enough for a finger, and each side a group by itself. In the brief each pair is one already. */
  roomy?: boolean;
}) {
  const id = useId();
  return (
    <>
      <div className={cn("grid sm:grid-cols-2", roomy ? "gap-4" : "gap-2")}>
        {sides.map((side) => (
          <div key={side.id} {...(roomy ? { role: "group", "aria-labelledby": `${id}-${side.id}` } : {})}
            className={cn("min-w-0", roomy ? "space-y-3 break-words rounded-md border bg-card p-4 text-sm sm:p-5 [&_figcaption_a]:py-4 [&_figure_button]:min-h-11" : "space-y-1")}>
            <p id={`${id}-${side.id}`} className={roomy ? "font-serif text-[2.4rem] leading-none" : "font-medium"}>{side.title}</p>
            {side.children}
          </div>
        ))}
      </div>
      {decision && <>
        <label className="block">Reason (optional)
          <Input maxLength={300} autoComplete="off" value={decision.reason} disabled={decision.disabled} readOnly={decision.readOnly}
            className={roomy ? "mt-1 h-11 max-w-xl" : undefined} onChange={(event) => decision.onReason(event.target.value)} />
        </label>
        <div className={cn("flex flex-wrap", roomy ? "gap-3" : "gap-2")}>{decision.buttons}</div>
        <div className="text-muted-foreground">{decision.note}</div>
      </>}
    </>
  );
}
