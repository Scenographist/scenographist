import { cva } from "class-variance-authority";
import type { SceneObject } from "@shared/scene";

/** Scene-object lifecycle plus the two transient states of a running job. */
export type DotStatus = SceneObject["status"] | "generating" | "failed";

const dot = cva("inline-block h-1.5 w-1.5 shrink-0 rounded-full", {
  variants: {
    status: {
      // Blockout is a hollow grey ring, draft an amber fill, final mint with a glow.
      blockout: "border border-status-blockout bg-transparent",
      draft: "bg-status-draft",
      final: "bg-status-final shadow-[0_0_4px_hsl(var(--primary))]",
      generating: "bg-status-generating animate-pulse",
      failed: "border border-status-failed bg-transparent",
    },
  },
});

export function StatusDot({ status }: { status: DotStatus }) {
  if (status === "failed")
    // Failed is never colour alone: the ring carries visible text.
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-mono text-destructive" data-status="failed">
        <span className={dot({ status })} aria-hidden />
        failed
      </span>
    );
  return <span className={dot({ status })} title={status} aria-label={status} data-status={status} />;
}
