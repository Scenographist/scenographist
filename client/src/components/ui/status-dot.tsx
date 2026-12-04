import { cva } from "class-variance-authority";
import type { SceneObject } from "@shared/scene";
const dot = cva("inline-block h-1.5 w-1.5 rounded-full", {
  variants: {
    status: {
      blockout: "bg-gray-400",
      draft: "bg-amber-400",
      final: "bg-emerald-300",
    },
  },
});
export function StatusDot({ status }: { status: SceneObject["status"] }) {
  return (
    <span className={dot({ status })} title={status} aria-label={status} />
  );
}
