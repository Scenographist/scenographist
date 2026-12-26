import { z } from "zod";
import type { Scene, SceneObject } from "../../../shared/scene";
import { apply, mul, rotationMatrix } from "./geometry";
import { IfcValidationError, inspectIfc, MIN_IFC_DIMENSION } from "./ifc-geometry";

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

type Box = { min: number[]; max: number[] };

/**
 * Exact rectangular through-openings on authored wall boxes: which wall each
 * one cuts, and why any other visible opening cannot be cut.
 */
export function readOpenings(scene: Scene) {
  const visible = new Map(scene.objects.filter(o => o.visible).map(o => [o.id, o]));
  const hosted = new Map<string, string>(), held = new Map<string, string>();
  const cuts = new Map<string, Box[]>();
  const eps = 1e-8;
  const volume = (b: Box) => b.max.reduce((n, v, i) => n * (v - b.min[i]), 1);
  const refuse = (o: SceneObject, wall: SceneObject | undefined | null | ""): string | Box => {
    if (!wall || !authoredWall(wall) || !exact(o)) return "qualified opening requires a visible, exact wall and exact opening";
    const m = rotationMatrix(wall.rotation);
    const inv = m[0].map((_, col) => m.map(row => row[col])) as typeof m;
    // Quarter turns keep a box square to its wall, so its extents just swap.
    const relative = mul(inv, rotationMatrix(o.rotation)).map(row => row.map(Math.abs));
    if (relative.some(row => row.some(n => n > 1e-9 && Math.abs(n - 1) > 1e-9))) return "opening axes must align with its wall";
    const at = apply(inv, [o.position.x - wall.position.x, o.position.y - wall.position.y, o.position.z - wall.position.z]);
    const size = [o.size.width, o.size.height, o.size.depth];
    const extent = relative.map(row => row.reduce((n, v, j) => n + Math.round(v) * size[j], 0));
    const half = [wall.size.width / 2, wall.size.height / 2, wall.size.depth / 2];
    const min = at.map((v, i) => v - extent[i] / 2), max = at.map((v, i) => v + extent[i] / 2);
    const inside = half.map((h, i) => min[i] >= -h - eps && max[i] <= h + eps);
    const spans = half.map((h, i) => min[i] <= -h + eps && max[i] >= h - eps);
    // Through the wall's depth, or through its width when it was drawn along Z.
    if (!(inside[0] && inside[1] && spans[2]) && !(inside[2] && inside[1] && spans[0]))
      return "opening must stay inside the wall face and pass through its depth";
    const cut = { min: min.map((v, i) => Math.max(v, -half[i])), max: max.map((v, i) => Math.min(v, half[i])) };
    const whole = wall.size.width * wall.size.height * wall.size.depth, left = eps * Math.max(...half);
    if (volume(cut) >= whole - left) return "opening removes the entire wall";
    const siblings = cuts.get(wall.id) ?? [];
    if (siblings.some(b => cut.min.every((v, i) => v < b.max[i] - eps && cut.max[i] > b.min[i] + eps)))
      return "opening overlaps another cut in the same wall";
    if ([...siblings, cut].reduce((n, b) => n + volume(b), 0) >= whole - left) return "openings remove the entire wall";
    return cut;
  };
  for (const o of Array.from(visible.values())) {
    if (o.kind !== "opening") continue;
    const wall = o.parentId && visible.get(o.parentId), result = refuse(o, wall);
    if (typeof result === "string") held.set(o.id, result);
    else {
      cuts.set(o.parentId!, [...(cuts.get(o.parentId!) ?? []), result]);
      hosted.set(o.id, o.parentId!);
    }
  }
  return { hosted, held };
}
const exact = (o: SceneObject) => !o.asset && o.provenance === "exact" && Object.values(o.size).every(v => v >= MIN_IFC_DIMENSION);
const authoredWall = (o: SceneObject) => o.kind === "wall" && exact(o);

/** The openings of a file with a site datum, where every one has to be cut. */
export function inspectSiteOpenings(scene: Scene) {
  const { hosted, held } = readOpenings(scene);
  for (const [id, reason] of Array.from(held)) throw new IfcValidationError(`${scene.objects.find(o => o.id === id)!.name}: ${reason}`);
  return hosted;
}

/** Undefined: packages queued before profiles. 2: authored walls are IfcWall, cut by their openings. */
export interface IfcOptions { site?: IfcSite; profile?: number }
export const cutsOpenings = (profile?: number) => (profile ?? 0) >= 2;

/** What each object is in the file: its body, its walls and the openings that cut them. */
export function ifcBodies(scene: Scene, { site, profile }: IfcOptions = {}) {
  const { objects, geometries } = inspectIfc(scene);
  let openings = new Map<string, string>(), walls = new Set<string>();
  if (cutsOpenings(profile)) {
    const read = readOpenings(scene), byId = new Map(objects.map(o => [o.id, o]));
    if (site) inspectSiteOpenings(scene);
    openings = read.hosted;
    walls = new Set(objects.filter(authoredWall).map(o => o.id));
    walls.forEach(id => geometries.set(id, { kind: "box" }));
    read.held.forEach((reason, id) => {
      const o = byId.get(id)!, wall = o.parentId ? byId.get(o.parentId) : undefined;
      geometries.set(id, { kind: "proxy", warning: `${o.name}: bounding-box proxy; ${reason}.` });
      if (wall && walls.has(wall.id)) geometries.set(wall.id, { kind: "proxy", warning: `${wall.name}: bounding-box proxy; ${o.name} is not cut out of it.` });
    });
  } else if (site) {
    openings = inspectSiteOpenings(scene);
    walls = new Set(openings.values());
    walls.forEach(id => geometries.set(id, { kind: "box" }));
  }
  openings.forEach((_, id) => geometries.set(id, { kind: "box" }));
  return { objects, geometries, openings, walls };
}
