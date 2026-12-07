import { cva } from "class-variance-authority";
import type { SceneObject } from "@shared/scene";
const dot = cva("inline-block h-1.5 w-1.5 rounded-full", {
  variants: {
    status: {
      blockout: "bg-status-blockout",
      draft: "bg-status-draft",
      final: "bg-status-final",
    },
  },
});
export function StatusDot({ status }: { status: SceneObject["status"] }) {
  return (
    <span className={dot({ status })} title={status} aria-label={status} />
  );
}
