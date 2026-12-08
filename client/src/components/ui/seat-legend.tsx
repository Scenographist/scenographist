import { cn } from "@/lib/utils";

/**
 * Seat heatmap legend for the Stage lens. Values are geometric estimates from
 * the scene, never sightline or safety certification.
 */
export function SeatLegend({
  state = "default",
  seat,
  visiblePercent,
  blockedBy,
}: {
  state?: "default" | "selected" | "disabled" | "error" | "loading";
  seat?: string;
  visiblePercent?: number;
  blockedBy?: string;
}) {
  const known = visiblePercent !== undefined && Number.isFinite(visiblePercent);
  return (
    <div className={cn("space-y-1 font-mono text-[11px]", state === "disabled" && "opacity-50")} data-state={state}>
      <div className="flex items-center gap-1.5">
        <span>0</span>
        <span className="h-1.5 w-24 rounded-sm bg-gradient-to-r from-destructive via-amber-400 to-primary" aria-hidden />
        <span>100 % visible</span>
      </div>
      {state === "loading" && <p role="status" className="text-muted-foreground">computing estimate…</p>}
      {state === "selected" && seat && (
        <p>
          seat {seat} · {known ? `${Math.round(visiblePercent!)} %` : "unavailable"}
        </p>
      )}
      {state === "disabled" && <p className="text-muted-foreground">seats outside the filter</p>}
      {state === "error" && <p role="alert" className="text-destructive">Blocked{blockedBy ? ` by ${blockedBy}` : ""}</p>}
      <p className="text-muted-foreground">Geometric estimate · not sightline or safety certification</p>
    </div>
  );
}
