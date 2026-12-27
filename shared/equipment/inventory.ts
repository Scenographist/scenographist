/** Every production component in a scene and what will be seen of it (#1156). */
import type { Scene, SceneObject } from "../scene";
import { isTypedEquipment } from "./kinds";

const OTHERS: Record<string, string> = { lighting_position: "Lighting bar or truss", fixture: "Light", seating_block: "Seating", masking: "Masking", led_wall: "LED wall (curved)", camera: "Camera" };
const label = (kind: string) => OTHERS[kind] ?? kind.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()).replace(/^Led /, "LED ");
export const isComponent = (o: Pick<SceneObject, "kind">) => isTypedEquipment(o.kind) || o.kind in OTHERS;
export interface InventoryRow {
  id: string; name: string; type: string;
  /** In the 3D view. "box" means the kind has no shape of its own there. */
  view: "drawn" | "hidden" | "box";
  /** In a final render, which draws only stored models. */
  render: "model" | "stand-in" | "not drawn";
}
/** Cameras, marks and cables are never part of a finished picture. */
const NEVER_RENDERED = new Set(["camera", "cable", "rigging_point"]);
/** `drawn` says whether the view has its own shape for a kind. */
export function stageInventory(scene: Pick<Scene, "objects">, drawn: (kind: string) => boolean): InventoryRow[] {
  return scene.objects.filter(isComponent).map((o) => ({
    id: o.id, name: o.name, type: label(o.kind),
    view: !o.visible ? "hidden" : drawn(o.kind) ? "drawn" : "box",
    render: !o.visible || NEVER_RENDERED.has(o.kind) ? "not drawn" : o.asset ? "model" : "stand-in",
  }));
}
/** Rows a designer should look at: visible, with no shape of their own. */
export const inventoryProblems = (rows: InventoryRow[]) => rows.filter((r) => r.view === "box");
