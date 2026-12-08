export function CostLine({
  amount,
  unit,
  state = "unavailable",
  unavailableReason = "no price configured",
}: {
  amount?: number;
  unit?: string;
  /** free: a local edit that spends nothing; failed: the estimate request itself failed. */
  state?: "known" | "estimating" | "unavailable" | "free" | "failed";
  unavailableReason?: string;
}) {
  return (
    <p className="text-xs text-muted-foreground font-mono" role="status" data-state={state}>
      {state === "known" && amount !== undefined && Number.isFinite(amount) && amount >= 0 && typeof unit === "string" && unit.trim()
        ? `Estimate · ${amount} ${unit.trim()}`
        : state === "estimating"
          ? "Estimate · calculating…"
          : state === "free"
            ? "Free · local edit · 0 credits"
            : state === "failed"
              ? "Estimate failed · retry before running"
              : `Estimate unavailable · ${unavailableReason}`}
    </p>
  );
}
