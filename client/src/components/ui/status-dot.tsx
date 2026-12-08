import { cva } from "class-variance-authority";
import type { SceneObject } from "@shared/scene";
const dot = cva("inline-block h-1.5 w-1.5 rounded-full", {
  variants: {
    status: {
      blockout: "bg-status-blockout",
      draft: "bg-status-draft",
      final: "bg-status-final",
      // Dress mode generation states (#9): a running job and a failed one.
      generating: "bg-primary animate-pulse",
      failed: "bg-destructive",
    },
  },
});
export function StatusDot({
  status,
}: {
  status: SceneObject["status"] | "generating" | "failed";
}) {
  return (
    <span className={dot({ status })} title={status} aria-label={status} />
  );
}
