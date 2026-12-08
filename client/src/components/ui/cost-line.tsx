export function CostLine({
  amount,
  unit,
  state = "unavailable",
}: {
  amount?: number;
  unit?: string;
  state?: "known" | "estimating" | "unavailable";
}) {
  return (
    <p className="text-xs text-muted-foreground font-mono" role="status">
      {state === "known" && amount !== undefined && Number.isFinite(amount) && amount >= 0 && unit?.trim()
        ? `Estimate · ${amount} ${unit}`
        : state === "estimating"
          ? "Estimate · calculating…"
          : "Estimate unavailable · no price configured"}
    </p>
  );
}
