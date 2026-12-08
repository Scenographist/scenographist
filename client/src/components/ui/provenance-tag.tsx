import type { SceneObject } from "@shared/scene";
import { cn } from "@/lib/utils";
import { StatusLabel } from "./status-label";

/** "mixed" is a package or selection holding both exact and visual-only parts. */
export type Provenance = SceneObject["provenance"] | "mixed";
const labels = { exact: "exact", "visual only": "visual only", mixed: "mixed" } as const;

/**
 * Provenance tag. `workflow` is the filled Studio tag; `sheet` is the d-tag
 * from the component sheet (9 px caps, hairline, no fill) used in tables,
 * file rows and lens readouts.
 */
export function ProvenanceTag({ value, variant = "workflow" }: { value: Provenance; variant?: "workflow" | "sheet" }) {
  if (variant === "sheet")
    return (
      <span
        data-variant="sheet"
        className={cn(
          "inline-flex items-center rounded-sm border border-white/[.08] bg-transparent px-1 py-px font-mono text-[9px] uppercase leading-none tracking-wider",
          value === "visual only" ? "text-amber-400" : value === "exact" ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {labels[value]}
      </span>
    );
  return <StatusLabel intent={value === "visual only" ? "warning" : "neutral"}>{labels[value]}</StatusLabel>;
}
