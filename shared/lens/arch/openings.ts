// Opening (aperture) schedule for the BIM pack (#140 H3). One row per visible
// opening, from the same geometry the Architecture lens draws on its plan:
// width along the opening's long axis, height, Bottom (m) = Y − height/2
// (the #298 convention) and Head (m) = Bottom + height. Hinge and swing are
// written as saved, or as the plan's drawn default when unset. Provenance says
// whether a dimension is authored ("exact") or reconstructed ("visual only");
// a visual-only row is never a checked dimension.
//
// Fit compares the opening with its host wall (parentId) in the wall's own
// frame, so a skewed wall is measured along its length, not along X or Z. Each
// way out of the wall is its own note: past either end of the wall, off the
// wall's centre line by more than half its thickness, the sill below the wall's
// base, the head above the wall's top. An opening with no host wall, or whose
// host wall is hidden, says so.
// Distances are metres to the millimetre. An excess of up to and including
// 1 mm is inside (owner decision on #494): each excess is rounded to whole
// nanometres first, so the verdict at exactly 1 mm does not depend on where
// the wall sits or how it is rotated.
import type { Scene, SceneObject } from "../../scene";
import { boxOf, openingType, rotate } from "../geometry";
import { csv, id, sourceText, type Cell, type PackSource } from "../experience/packs";
import { planOpenings } from "./plan";

export const OPENING_HEADER = [
  "Opening ID", "Opening", "Type", "Host wall ID", "Host wall", "Width (m)", "Height (m)", "Bottom (m)", "Head (m)",
  "Hinge", "Swing", "X (m)", "Z (m)", "Yaw (deg)", "Fit", "Provenance", "Source",
];
export const FIT_INSIDE = "within host wall";
const TOLERANCE = 0.001;
const nanometres = (metres: number) => Math.round(metres * 1e9);
/** True when an excess (metres) is past the 1 mm tolerance, compared in whole nanometres. */
const beyond = (excess: number) => nanometres(excess) > nanometres(TOLERANCE);
const metres = (v: number) => `${Number(v.toFixed(3))} m`;

/** How an opening sits in its host wall: FIT_INSIDE, or one note per way it leaves the wall. */
export function openingFit(opening: SceneObject, wall: SceneObject | undefined): string {
  if (!wall) return "no host wall";
  const long = wall.size.width >= wall.size.depth;
  const along = rotate(long ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 }, { x: 0, y: wall.rotation.y, z: 0 });
  const half = (long ? wall.size.width : wall.size.depth) / 2;
  const thickness = long ? wall.size.depth : wall.size.width;
  // The opening's footprint corners, in the wall's frame: s along the wall, t across it.
  const ow = opening.size.width / 2, od = opening.size.depth / 2;
  const corners = [[-ow, -od], [ow, -od], [ow, od], [-ow, od]].map(([x, z]) => {
    const r = rotate({ x, y: 0, z }, { x: 0, y: opening.rotation.y, z: 0 });
    const dx = opening.position.x + r.x - wall.position.x, dz = opening.position.z + r.z - wall.position.z;
    return dx * along.x + dz * along.z;
  });
  const centre = (opening.position.x - wall.position.x) * -along.z + (opening.position.z - wall.position.z) * along.x;
  const notes: string[] = [];
  const past = Math.max(Math.max(...corners) - half, -half - Math.min(...corners));
  if (beyond(past)) notes.push(`extends ${metres(past)} past host wall end`);
  const off = Math.abs(centre) - thickness / 2;
  if (beyond(off)) notes.push(`centre ${metres(off)} off host wall line`);
  const o = boxOf(opening), w = boxOf(wall);
  if (beyond(w.min.y - o.min.y)) notes.push(`sill ${metres(w.min.y - o.min.y)} below host wall base`);
  if (beyond(o.max.y - w.max.y)) notes.push(`head ${metres(o.max.y - w.max.y)} above host wall top`);
  return notes.length ? notes.join("; ") : FIT_INSIDE;
}

export function openingScheduleCsv(scene: Scene, source: PackSource) {
  const visible = scene.objects.filter((o) => o.visible);
  const byId = new Map(visible.map((o) => [o.id, o]));
  const all = new Map(scene.objects.map((o) => [o.id, o]));
  const widths = new Map(planOpenings(visible).map((p) => [p.id, p.width]));
  const rows: Cell[][] = visible
    .filter((o) => o.kind === "opening")
    .sort((a, b) => (a.parentId ?? "").localeCompare(b.parentId ?? "") || a.id.localeCompare(b.id))
    .map((o) => {
      const p = o.params as { hinge?: string; swing?: string };
      const host = o.parentId ? byId.get(o.parentId) : undefined;
      const wall = host?.kind === "wall" ? host : undefined;
      const door = openingType(o) === "door";
      const bottom = o.position.y - o.size.height / 2;
      return [
        id(o.id), o.name, openingType(o), wall ? id(wall.id) : "", wall ? wall.name : "none",
        widths.get(o.id)!, o.size.height, bottom, bottom + o.size.height,
        door ? p.hinge ?? "left (default)" : "", door ? p.swing ?? "in (default)" : "",
        o.position.x, o.position.z, o.rotation.y,
        !wall && o.parentId && all.get(o.parentId)?.kind === "wall" ? "host wall hidden" : openingFit(o, wall),
        o.provenance === "exact" ? "exact" : "visual only", sourceText(source),
      ];
    });
  return csv(OPENING_HEADER, rows);
}
