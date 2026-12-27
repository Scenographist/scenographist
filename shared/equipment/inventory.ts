/** Every production component in a scene and what will be seen of it (#1156). */
import type { Scene, SceneObject } from "../scene";
import { exactShape } from "./exact";
import { isTypedEquipment } from "./kinds";

const OTHERS: Record<string, string> = { lighting_position: "Lighting bar or truss", fixture: "Light", seating_block: "Seating", masking: "Masking", led_wall: "LED wall (curved)", camera: "Camera" };
const label = (kind: string) => OTHERS[kind] ?? kind.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()).replace(/^Led /, "LED ");
export const isComponent = (o: Pick<SceneObject, "kind">) => isTypedEquipment(o.kind) || o.kind in OTHERS;
export interface InventoryRow {
  id: string; name: string; type: string;
  /** In the 3D view. "box" means the kind has no shape of its own there. */
  view: "drawn" | "hidden" | "box";
  /** What a final render could draw. It refuses stand-ins. */
  render: "exact" | "model" | "stand-in" | "not drawn";
  /** Why there is no exact shape, when it is a stand-in. */
  reason: string | null;
}
/** `drawn` says whether the view has its own shape for a kind. */
export function stageInventory(scene: Pick<Scene, "objects">, drawn: (kind: string) => boolean): InventoryRow[] {
  return scene.objects.filter(isComponent).map((o) => {
    const shape = exactShape(o);
    return {
    id: o.id, name: o.name, type: label(o.kind),
    view: !o.visible ? "hidden" : drawn(o.kind) ? "drawn" : "box",
    render: !o.visible || !shape ? "not drawn" : "recipe" in shape ? "exact" : o.asset ? "model" : "stand-in",
    reason: shape && "reason" in shape ? shape.reason : null,
  }; });
}
/** Rows a designer should look at: visible, with no shape of their own. */
export const inventoryProblems = (rows: InventoryRow[]) => rows.filter((r) => r.view === "box");
