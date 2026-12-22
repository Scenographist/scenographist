import { z } from "zod";
import type { Scene, SceneObject } from "../../../shared/scene";
import { apply, mul, rotationMatrix } from "./geometry";
import { IfcValidationError, MIN_IFC_DIMENSION } from "./ifc-geometry";

const metre = z.number().finite().min(-1e9).max(1e9);
export const ifcSiteSchema = z.object({
  crs: z.string().min(1).max(180), east_m: metre, north_m: metre, elevation_m: metre,
  rotation_deg: z.number().finite().min(-360).max(360), scale: z.number().finite().min(0.5).max(2),
}).strict();
export type IfcSite = z.infer<typeof ifcSiteSchema>;

/** Scene [x,y,z] metres, right handed Y up, to the explicit projected site datum. */
export function sceneToSite(site: IfcSite, point: SceneObject["position"]) {
  const t = site.rotation_deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  return {
    x: site.east_m + site.scale * (c * point.x + s * point.z),
    y: site.north_m + site.scale * (s * point.x - c * point.z),
    z: site.elevation_m + site.scale * point.y,
  };
}

export function siteToScene(site: IfcSite, point: SceneObject["position"]) {
  const t = site.rotation_deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  const east = (point.x - site.east_m) / site.scale, north = (point.y - site.north_m) / site.scale;
  return { x: c * east + s * north, y: (point.z - site.elevation_m) / site.scale, z: s * east - c * north };
}

/** This profile represents exact rectangular through-openings on authored wall boxes. */
export function inspectSiteOpenings(scene: Scene) {
  const visible = new Map(scene.objects.filter(o => o.visible).map(o => [o.id, o]));
  const hosted = new Map<string, string>();
  const occupied = new Map<string, { minX: number; maxX: number; minY: number; maxY: number }[]>();
  const exact = (o: SceneObject) => !o.asset && o.provenance === "exact" && Object.values(o.size).every(v => v >= MIN_IFC_DIMENSION);
  for (const o of Array.from(visible.values())) {
    if (o.kind !== "opening") continue;
    const wall = o.parentId && visible.get(o.parentId);
    if (!wall || wall.kind !== "wall" || !exact(wall) || !exact(o))
      throw new IfcValidationError(`${o.name}: qualified opening requires a visible, exact wall and exact opening`);
    const m = rotationMatrix(wall.rotation);
    const inv = m[0].map((_, col) => m.map(row => row[col])) as typeof m;
    const relative = mul(inv, rotationMatrix(o.rotation));
    if (relative.some((row, i) => row.some((n, j) => Math.abs(n - Number(i === j)) > 1e-9)))
      throw new IfcValidationError(`${o.name}: opening axes must align with its wall`);
    const [x, y, z] = apply(inv, [o.position.x - wall.position.x, o.position.y - wall.position.y, o.position.z - wall.position.z]);
    const cut = { minX: x - o.size.width / 2, maxX: x + o.size.width / 2, minY: y - o.size.height / 2, maxY: y + o.size.height / 2 };
    const eps = 1e-8;
    if (cut.minX < -wall.size.width / 2 - eps || cut.maxX > wall.size.width / 2 + eps ||
      cut.minY < -wall.size.height / 2 - eps || cut.maxY > wall.size.height / 2 + eps ||
      o.size.depth + eps < wall.size.depth + 2 * Math.abs(z))
      throw new IfcValidationError(`${o.name}: opening must stay inside the wall face and pass through its depth`);
    if (cut.maxX - cut.minX >= wall.size.width - eps && cut.maxY - cut.minY >= wall.size.height - eps)
      throw new IfcValidationError(`${o.name}: opening removes the entire wall`);
    const siblings = occupied.get(wall.id) ?? [];
    if (siblings.some(b => cut.minX < b.maxX - eps && cut.maxX > b.minX + eps && cut.minY < b.maxY - eps && cut.maxY > b.minY + eps))
      throw new IfcValidationError(`${o.name}: opening overlaps another cut in the same wall`);
    const cuts = [...siblings, cut];
    const removedArea = cuts.reduce((n, hole) => n + (hole.maxX - hole.minX) * (hole.maxY - hole.minY), 0);
    if (removedArea >= wall.size.width * wall.size.height - eps) throw new IfcValidationError(`${o.name}: openings remove the entire wall`);
    occupied.set(wall.id, cuts);
    hosted.set(o.id, wall.id);
  }
  return hosted;
}
