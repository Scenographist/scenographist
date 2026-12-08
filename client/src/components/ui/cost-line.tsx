export function CostLine({
  amount,
  unit,
  state = "unavailable",
  unavailableReason = "no price configured",
}: {
  amount?: number;
  unit?: string;
  state?: "known" | "estimating" | "unavailable";
  unavailableReason?: string;
}) {
  return (
    <p className="text-xs text-muted-foreground font-mono" role="status">
      {state === "known" && amount !== undefined && Number.isFinite(amount) && amount >= 0 && typeof unit === "string" && unit.trim()
        ? `Estimate · ${amount} ${unit.trim()}`
        : state === "estimating"
          ? "Estimate · calculating…"
          : `Estimate unavailable · ${unavailableReason}`}
    </p>
  );
}
