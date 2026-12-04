import { cva } from "class-variance-authority";
import type { SceneObject } from "@shared/scene";
const labels = { exact: "exact", "visual only": "visual only" } as const;
const tag = cva(
  "inline-block rounded-sm border px-1.5 py-0.5 text-[11px] font-mono",
  {
    variants: {
      value: {
        exact: "text-muted-foreground",
        "visual only": "text-amber-500",
      },
    },
  },
);
export function ProvenanceTag({ value }: { value: SceneObject["provenance"] }) {
  return <span className={tag({ value })}>{labels[value]}</span>;
}
