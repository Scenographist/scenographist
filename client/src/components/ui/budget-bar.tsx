import { cn } from "@/lib/utils";

/**
 * A Games lens budget bar. Only a measured count fills the bar; anything else
 * reads "unavailable" and is never a frame-rate or hardware benchmark.
 */
export function BudgetBar({
  label,
  measured,
  budget,
  selected,
  disabled,
  unavailableReason = "needs an engine capture",
}: {
  label: string;
  measured?: number;
  budget?: number;
  selected?: boolean;
  disabled?: boolean;
  unavailableReason?: string;
}) {
  const known = measured !== undefined && Number.isFinite(measured) && measured >= 0;
  const hasBudget = budget !== undefined && Number.isFinite(budget) && budget > 0;
  const over = known && hasBudget && measured! > budget!;
  const fmt = (n: number) => n.toLocaleString("en-GB").replace(/,/g, " ");
  return (
    <div
      className={cn("w-full min-w-0 space-y-1 font-mono text-[11px]", selected && "text-primary", disabled && "opacity-50")}
      data-state={!known ? "empty" : over ? "error" : selected ? "selected" : "default"}
    >
      <div className="flex justify-between gap-2">
        <span>{label}</span>
        <span className={cn(over && "text-destructive")}>
          {!known ? "unavailable" : hasBudget ? `${fmt(measured!)} / ${fmt(budget!)}` : `${fmt(measured!)} measured`}
        </span>
      </div>
      <div className="h-1 w-full rounded-sm bg-muted">
        {known && hasBudget && (
          <div className={cn("h-1 rounded-sm", over ? "bg-destructive" : "bg-primary")} style={{ width: `${Math.min(100, (measured! / budget!) * 100)}%` }} />
        )}
      </div>
      {over && <p role="alert" className="text-destructive">Over budget</p>}
      {!known && <p className="text-muted-foreground">unavailable · {unavailableReason}</p>}
    </div>
  );
}
