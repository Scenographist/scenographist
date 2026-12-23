import type { ReactNode } from "react";
import { EyeOff, Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import { StatusDot, type DotStatus } from "./status-dot";
import { ProvenanceTag, type Provenance } from "./provenance-tag";

export type OutlinerRowState = "default" | "selected" | "locked" | "failed" | "generating";

/**
 * One object row in an outliner. Selected = mint inset edge; hidden rows fade
 * to 45 % with a struck eye; locked rows cannot be selected.
 */
export function OutlinerRow({
  name,
  status,
  provenance,
  state = "default",
  hidden,
  onSelect,
}: {
  name: string;
  status: DotStatus;
  provenance: Provenance;
  state?: OutlinerRowState;
  hidden?: boolean;
  onSelect?: () => void;
}) {
  const dot: DotStatus = state === "failed" ? "failed" : state === "generating" ? "generating" : status;
  return (
    <button
      type="button"
      data-state={state}
      aria-pressed={state === "selected"}
      disabled={state === "locked"}
      onClick={onSelect}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1 text-left font-mono text-xs hover:bg-accent disabled:cursor-not-allowed",
        state === "selected" && "bg-primary/10 text-primary shadow-[inset_2px_0_0_hsl(var(--primary))]",
        state === "failed" && "text-destructive",
        hidden && "opacity-[.45]",
      )}
    >
      <StatusDot status={dot} />
      <span className="min-w-0 flex-1 truncate">
        {name}
        {state === "locked" && " · locked"}
        {state === "generating" && " · generating"}
      </span>
      {state === "locked" && <Lock className="h-3 w-3" aria-hidden />}
      {hidden && <EyeOff className="h-3 w-3" aria-label="hidden" />}
      <ProvenanceTag value={provenance} variant="sheet" />
    </button>
  );
}

export function OutlinerEmpty({ children = "No objects · draw or add a box" }: { children?: ReactNode }) {
  return <p className="px-2 py-1 font-mono text-xs text-muted-foreground">{children}</p>;
}
