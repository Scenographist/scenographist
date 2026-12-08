import { Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatLength } from "@/lib/units";

/**
 * A dimension label with its snap indicator. Lengths go through formatLength
 * (metres, one decimal) unless the caller passes preformatted text for a
 * deliberate mm or two-decimal context.
 */
export function DimensionLabel({
  metres,
  text,
  snap,
  state = "default",
  error,
}: {
  metres?: number;
  text?: string;
  /** e.g. "edge · 0.5 m"; omitted when nothing snapped. */
  snap?: string;
  state?: "default" | "editing" | "locked" | "error";
  error?: string;
}) {
  const value = text ?? (metres !== undefined && Number.isFinite(metres) ? formatLength(metres) : "unavailable");
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 font-mono text-[11px]" data-state={state}>
      <span
        className={cn(
          "rounded-sm border bg-background px-1 py-px",
          state === "editing" && "border-primary text-primary",
          state === "locked" && "text-muted-foreground",
          state === "error" && "border-destructive text-destructive",
        )}
      >
        {value}
        {state === "editing" && " · editing"}
        {state === "locked" && <> · locked <Lock className="inline h-2.5 w-2.5" aria-hidden /></>}
      </span>
      {snap && (
        <span className="inline-flex items-center gap-1 text-muted-foreground" aria-label={`snap ${snap}`}>
          <span className="inline-block h-1.5 w-1.5 rotate-45 border border-primary" aria-hidden />
          {snap}
        </span>
      )}
      {state === "error" && error && <span role="alert" className="text-destructive">{error}</span>}
    </span>
  );
}
