import { cn } from "@/lib/utils";

/**
 * A Command rail operation row. Free local edits say so. A paid row shows its
 * cost preflight (`price`, from the pricing service) before it can be chosen;
 * a paid row without a verified price is blocked and reads "price unavailable".
 */
export function OperationRow({
  summary,
  cost,
  state = "default",
  price,
  reason,
  selected,
  onToggle,
}: {
  summary: string;
  cost: "free" | "paid" | "unpriced";
  /** Verified preflight for a paid row, e.g. "30 credits". Required for paid rows to be enabled. */
  price?: string;
  state?: "default" | "blocked" | "loading";
  reason?: string;
  selected?: boolean;
  onToggle?: () => void;
}) {
  if (state === "loading")
    return <p role="status" className="px-2 py-1 font-mono text-xs text-muted-foreground">Reading command…</p>;
  const priced = cost === "paid" && typeof price === "string" && price.trim() !== "";
  const blocked = state === "blocked" || cost === "unpriced" || (cost === "paid" && !priced);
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
          {cost === "free" ? "free · local" : priced ? `paid · estimate ${price!.trim()}` : "paid · price unavailable"}
        </span>
      </span>
      {blocked && reason && <span className="text-[11px] text-destructive">{reason}</span>}
    </button>
  );
}
