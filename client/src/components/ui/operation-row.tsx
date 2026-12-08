import { cn } from "@/lib/utils";

/**
 * A Command rail operation row. Free local edits say so; a paid row with no
 * verified quote is blocked and reads "price unavailable".
 */
export function OperationRow({
  summary,
  cost,
  state = "default",
  reason,
  selected,
  onToggle,
}: {
  summary: string;
  cost: "free" | "paid" | "unpriced";
  state?: "default" | "blocked" | "loading";
  reason?: string;
  selected?: boolean;
  onToggle?: () => void;
}) {
  if (state === "loading")
    return <p role="status" className="px-2 py-1 font-mono text-xs text-muted-foreground">Reading command…</p>;
  const blocked = state === "blocked" || cost === "unpriced";
  return (
    <button
      type="button"
      data-state={blocked ? "blocked" : state}
      aria-pressed={!!selected}
      disabled={blocked}
      onClick={onToggle}
      className={cn(
        "flex w-full min-w-0 flex-col gap-0.5 rounded-sm border px-2 py-1 text-left font-mono text-xs hover:bg-accent disabled:cursor-not-allowed",
        selected && !blocked && "border-dashed border-primary",
        blocked && "opacity-70",
      )}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate">{summary}</span>
        <span className={cn("shrink-0 text-[11px]", cost === "free" ? "text-muted-foreground" : "text-amber-400")}>
          {cost === "free" ? "free · local" : cost === "paid" ? "paid" : "paid · price unavailable"}
        </span>
      </span>
      {blocked && reason && <span className="text-[11px] text-destructive">{reason}</span>}
    </button>
  );
}
