// Opening (aperture) schedule for the BIM pack (#140 H3). One row per visible
// opening, from the same geometry the Architecture lens draws on its plan:
// width along the opening's long axis, height, and Bottom (m) = Y − height/2
// (the #298 convention). Hinge and swing are written as saved, or as the plan's
// drawn default when unset. Provenance says whether a dimension is authored
// ("exact") or reconstructed ("visual only"); a visual-only row is never a
// checked dimension.
import type { Scene } from "../../scene";
import { openingType } from "../geometry";
import { csv, id, sourceText, type Cell, type PackSource } from "../experience/packs";
import { planOpenings } from "./plan";

export const OPENING_HEADER = [
  "Opening ID", "Opening", "Type", "Host wall ID", "Host wall", "Width (m)", "Height (m)", "Bottom (m)",
  "Hinge", "Swing", "X (m)", "Z (m)", "Yaw (deg)", "Provenance", "Source",
];

export function openingScheduleCsv(scene: Scene, source: PackSource) {
  const visible = scene.objects.filter((o) => o.visible);
  const byId = new Map(visible.map((o) => [o.id, o]));
  const widths = new Map(planOpenings(visible).map((p) => [p.id, p.width]));
  const rows: Cell[][] = visible
    .filter((o) => o.kind === "opening")
    .sort((a, b) => (a.parentId ?? "").localeCompare(b.parentId ?? "") || a.id.localeCompare(b.id))
    .map((o) => {
      const p = o.params as { hinge?: string; swing?: string };
      const host = o.parentId ? byId.get(o.parentId) : undefined;
      const wall = host?.kind === "wall" ? host : undefined;
      const door = openingType(o) === "door";
      return [
        id(o.id), o.name, openingType(o), wall ? id(wall.id) : "", wall ? wall.name : "none",
        widths.get(o.id)!, o.size.height, o.position.y - o.size.height / 2,
        door ? p.hinge ?? "left (default)" : "", door ? p.swing ?? "in (default)" : "",
        o.position.x, o.position.z, o.rotation.y,
        o.provenance === "exact" ? "exact" : "visual only", sourceText(source),
      ];
    });
  return csv(OPENING_HEADER, rows);
}
