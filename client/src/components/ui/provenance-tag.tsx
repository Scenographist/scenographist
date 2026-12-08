import type { SceneObject } from "@shared/scene";
import { StatusLabel } from "./status-label";
const labels = { exact: "exact", "visual only": "visual only" } as const;
export function ProvenanceTag({ value }: { value: SceneObject["provenance"] }) {
  return <StatusLabel intent={value === "exact" ? "neutral" : "warning"}>{labels[value]}</StatusLabel>;
}
