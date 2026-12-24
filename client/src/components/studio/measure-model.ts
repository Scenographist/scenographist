/**
 * What Field measured (#156): two scene points, the objects they are on, and
 * how they were found. Pure: a measurement is never written to the scene.
 */
import { distance, type Scene, type SceneObject } from "@shared/scene";
import { pointInPolygon, rotate, unrotate, type Vec2 } from "@shared/lens/geometry";
import { segmentGap } from "@shared/lens/experience/planar";
import { formatLength } from "@/lib/units";
import { shortName } from "./canvas-names";
import { partParams } from "./part-view";

export interface Point { x: number; y: number; z: number }
export interface MeasuredEnd extends Point { objectId?: string; snapped?: "edge" | "corner" }
export interface Measured {
  metres: number;
  a: MeasuredEnd;
  b: MeasuredEnd;
  /** points: along the line between them. plan: seen from above, heights left out. gap: the clear gap in plan between two objects. */
  kind: "points" | "plan" | "gap";
}

const UNSNAPPED = new Set(["world", "part", "camera", "figure"]);
/** The nearest of an object's twelve box edges, and the corner when the place on it is close to one. */
function nearestEdge(o: SceneObject, p: Point, reach: number) {
  const at = unrotate({ x: p.x - o.position.x, y: p.y - o.position.y, z: p.z - o.position.z }, o.rotation);
  const half = { x: o.size.width / 2, y: o.size.height / 2, z: o.size.depth / 2 }, axes = ["x", "y", "z"] as const;
  let best: { point: Point; away: number; corner: boolean } | null = null;
  for (const along of axes) {
    const [u, v] = axes.filter((axis) => axis !== along);
    const run = Math.max(-half[along], Math.min(half[along], at[along])), side = Math.sign(at[along] || 1) * half[along];
    // A finger's reach can be longer than the side: its middle still means the edge.
    const corner = Math.abs(run - side) <= Math.min(reach, half[along] * 0.4);
    for (const su of [-1, 1]) for (const sv of [-1, 1]) {
      const away = distance({ x: 0, y: 0, z: 0, [along]: run, [u]: su * half[u], [v]: sv * half[v] } as Point, at);
      if (!best || away < best.away) best = { point: { x: 0, y: 0, z: 0, [along]: corner ? side : run, [u]: su * half[u], [v]: sv * half[v] } as Point, away, corner };
    }
  }
  const turned = rotate(best!.point, o.rotation);
  return { ...best!, point: { x: turned.x + o.position.x, y: turned.y + o.position.y, z: turned.z + o.position.z } };
}
/**
 * A picked point, moved to the edge or corner it was meant for when one is
 * within `reach` metres. `flat` looks from above: heights do not count there.
 */
export function snapPick(scene: Pick<Scene, "objects">, p: Point, objectId: string | undefined, reach: number, flat: boolean): MeasuredEnd {
  const picked = scene.objects.find((o) => o.id === objectId);
  // The object under the pointer, the openings in it and what stands on it there; on the floor, whatever is near.
  const candidates = scene.objects.filter((o) => o.visible && !UNSNAPPED.has(o.kind) && (!picked || o.id === picked.id || o.parentId === picked.id || o.position.y - o.size.height / 2 >= p.y - 0.05));
  let best: { end: MeasuredEnd; score: number } | null = null;
  for (const o of candidates) {
    // From above, compare at the height of the object's own top.
    const box = flat ? { ...p, y: o.position.y + o.size.height / 2 } : p;
    const found = nearestEdge(o, box, reach);
    if (found.away > reach) continue;
    // A jamb is wanted before the wall it is in, when both are about as near.
    const score = found.away - (o.kind === "opening" ? reach / 4 : 0);
    if (!best || score < best.score) best = { end: { ...found.point, objectId: o.id, snapped: found.corner ? "corner" : "edge" }, score };
  }
  return best?.end ?? { ...p, ...(objectId ? { objectId } : {}) };
}
export function measureEnds(a: MeasuredEnd, b: MeasuredEnd, flat: boolean): Measured {
  return flat ? { a, b, kind: "plan", metres: Math.hypot(a.x - b.x, a.z - b.z) } : { a, b, kind: "points", metres: distance(a, b) };
}
/** An object's outline from above, tilted ones too: the hull of its eight corners. */
function outline(o: SceneObject): Vec2[] {
  const points: Vec2[] = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    const r = rotate({ x: (x * o.size.width) / 2, y: (y * o.size.height) / 2, z: (z * o.size.depth) / 2 }, o.rotation);
    points.push({ x: r.x + o.position.x, z: r.z + o.position.z });
  }
  points.sort((a, b) => a.x - b.x || a.z - b.z);
  const half = (from: Vec2[]) => from.reduce<Vec2[]>((line, p) => {
    while (line.length > 1) {
      const a = line[line.length - 2], b = line[line.length - 1];
      if ((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x) > 1e-12) break;
      line.pop();
    }
    return [...line, p];
  }, []).slice(0, -1);
  return [...half(points), ...half([...points].reverse())];
}
/** The clear gap in plan between two objects as they are turned, with the line that shows it. */
export function gapBetween(from: SceneObject, to: SceneObject): Measured {
  const p = outline(from), q = outline(to);
  const at = (pair: [Vec2, Vec2]): Measured => ({ kind: "gap", metres: Math.hypot(pair[0].x - pair[1].x, pair[0].z - pair[1].z),
    a: { x: pair[0].x, y: 0, z: pair[0].z, objectId: from.id }, b: { x: pair[1].x, y: 0, z: pair[1].z, objectId: to.id } });
  const middle = (points: Vec2[]) => ({ x: points.reduce((n, o) => n + o.x, 0) / points.length, z: points.reduce((n, o) => n + o.z, 0) / points.length });
  const edges = (points: Vec2[]) => points.map((point, i) => [point, points[(i + 1) % points.length]] as const);
  const crossing = edges(p).some(([a, b]) => edges(q).some(([c, d]) => segmentGap(a, b, c, d) === 0));
  if (crossing || pointInPolygon(p[0], q) || pointInPolygon(q[0], p)) { const mid = middle([middle(p), middle(q)]); return at([mid, mid]); }
  const onto = (o: Vec2, [a, b]: readonly [Vec2, Vec2]): Vec2 => {
    const dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((o.x - a.x) * dx + (o.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    return { x: a.x + dx * t, z: a.z + dz * t };
  };
  const pairs: [Vec2, Vec2][] = [...p.flatMap((o) => edges(q).map((e): [Vec2, Vec2] => [o, onto(o, e)])), ...q.flatMap((o) => edges(p).map((e): [Vec2, Vec2] => [onto(o, e), o]))];
  const away = (pair: [Vec2, Vec2]) => Math.hypot(pair[0].x - pair[1].x, pair[0].z - pair[1].z), least = Math.min(...pairs.map(away));
  // Two sides that face each other are equally near all along: draw it in the middle.
  const near = pairs.filter((pair) => away(pair) - least < 1e-6);
  return at([middle(near.map((pair) => pair[0])), middle(near.map((pair) => pair[1]))]);
}
/** The line to draw. One measured from above is level: a slanted one is longer than its number. */
export function measuredEnds({ a, b, kind }: Measured): [Point, Point] {
  const top = Math.max(a.y, b.y);
  return kind === "plan" ? [{ x: a.x, y: top, z: a.z }, { x: b.x, y: top, z: b.z }] : [a, b];
}

/** Two decimals: "1.9 m" does not say whether a chair fits. */
export const measuredLength = (metres: number) => formatLength(metres, undefined, 2);
export const objectName = (o: SceneObject) => (o.kind === "part" ? partParams(o).name : o.name);
/** A name read from the right is kept apart, so it does not turn the arrow or the number round. */
const isolated = (name: string) => (/[\u0590-\u08ff\ufb1d-\ufefc]/.test(name) ? `\u2068${name}\u2069` : name);
/** "Vitrine 4 → Opening B"; empty when neither end is on an object. */
export function measuredBetween(scene: Pick<Scene, "objects">, m: Measured) {
  const name = (end: MeasuredEnd) => { const o = scene.objects.find((x) => x.id === end.objectId); return o && isolated(shortName(objectName(o))); };
  const a = name(m.a), b = name(m.b);
  if (!a && !b) return "";
  return a === b && m.a.objectId === m.b.objectId ? `On ${a}` : `${a ?? "A point"} → ${b ?? "a point"}`;
}
/** How it was found, in words. */
export function measuredHow(m: Measured) {
  if (m.kind === "gap") return m.metres < 0.0005 ? "No clear gap in plan: they touch or overlap" : "Clear gap in plan, between their footprints";
  const ends = [m.a.snapped, m.b.snapped], where = m.kind === "plan" ? "Seen from above" : "Along the line";
  if (!ends[0] && !ends[1]) return where;
  return `${where} · ${ends.map((s) => s ?? "point").join(" to ")}, snapped`;
}
/** One line for a note, or for a list outside Field. */
export function measuredText(scene: Pick<Scene, "objects">, m: Measured) {
  const between = measuredBetween(scene, m);
  return `${between ? `${between} · ` : ""}${measuredLength(m.metres)}`;
}
