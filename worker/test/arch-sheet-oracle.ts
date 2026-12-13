/**
 * Independent checks of the BIM pack's architectural sheets (B110 #492, B111
 * #493). Expected values are recomputed here from the source scene's objects;
 * nothing is imported from the writers (`shared/export/*`, `shared/lens/arch/*`,
 * the CSV helpers), only scene types and the PDF vector reader.
 *
 *  - Plan (bim/plan.pdf): walls and openings are measured from the sheet's
 *    vectors at the scale the sheet states, and compared with the scene. The
 *    label (units and source take) is a separate check on the sheet's text, so
 *    a sheet with one take's geometry under another take's label fails on
 *    geometry, and a sheet with the right geometry and the wrong label fails
 *    on the label.
 *  - Opening schedule (bim/opening-schedule.csv): every one of the 17 columns
 *    of every expected row, and the set of rows (missing, extra, repeated).
 *
 * Each problem has a `kind`, so a test can assert why a sheet was refused.
 * Scope: unrotated walls, openings and other drawn objects (rotation.y = 0),
 * walls and other objects of exact provenance (solid linework), an explicit
 * params.type on each opening, each opening inside its host wall. Anything
 * else throws: the oracle does not guess.
 *
 * Not measured on the plan: dashed outlines other than door swings (rooms),
 * open lines other than the scale bar (dimension strings, the title rule),
 * and where any text sits.
 */
import type { SceneObject } from "../../shared/scene";
import { outlines, pdfVectors, type PageVectors, type VectorPath } from "./pdf-vectors";

export interface Problem { kind: string; message: string }
type Obj = Pick<SceneObject, "id" | "name" | "kind" | "role" | "parentId" | "params" | "position" | "size" | "rotation" | "visible" | "provenance">;

const POINTS_PER_MM = 72 / 25.4;
/** One millimetre in the building: 0.02 mm on a 1:50 sheet. */
const TOLERANCE_M = 0.001;
const m2 = (v: number) => `${v.toFixed(2)} m`;
const m3 = (v: number) => `${v.toFixed(3)} m`;
const unrotated = (o: Obj) => {
  if (o.rotation.x !== 0 || o.rotation.y !== 0 || o.rotation.z !== 0) throw new Error(`arch-sheet-oracle: ${o.id} is rotated; only unrotated walls and openings are covered`);
  return o;
};
const drawnWalls = (objects: Obj[]) => objects.filter((o) => o.visible && o.kind === "wall").map(unrotated);
const drawnOpenings = (objects: Obj[]) => objects.filter((o) => o.visible && o.kind === "opening").map(unrotated);
function openingKind(o: Obj): "door" | "window" {
  const type = (o.params as { type?: unknown }).type;
  if (type !== "door" && type !== "window") throw new Error(`arch-sheet-oracle: ${o.id} has no explicit params.type`);
  return type;
}

// ---- Plan geometry ---------------------------------------------------------

/** A rectangle on the sheet, in metres at the sheet's scale. */
export interface SheetRect {
  /** Centre: x to the right, y up the sheet (scene −Z). */
  cx: number; cy: number;
  /** Long and short side. */
  long: number; short: number;
  /** Extent across the sheet (scene X) and up it (scene Z). */
  w: number; h: number;
  /** True when the long side runs across the sheet (scene X). */
  alongX: boolean;
  /** The same rectangle's bounds in page points, for building altered copies. */
  pt: { minX: number; maxX: number; minY: number; maxY: number };
}
/** A door swing on the sheet, in metres: the hinge, and the free end of the leaf closed and open. */
export interface SheetSwing { hinge: XY; closed: XY; open: XY }
interface XY { x: number; y: number }
export interface PlanMeasure {
  /** Scale denominator the sheet states ("Scale 1:50"). */
  statedScale: number;
  /** Scale denominator measured from the scale bar's one-metre ticks. */
  barScale: number;
  walls: SheetRect[];
  openings: SheetRect[];
  /** Solid stroked rectangles that coincide with a wall's fill (its outline). */
  wallOutlines: SheetRect[];
  /** Every other solid stroked rectangle: neither a wall's outline nor across a wall. */
  others: SheetRect[];
  /** Solid closed outlines that are not axis-aligned rectangles. */
  unreadable: number;
  /** Door swings: dashed closed outlines whose every later vertex is one radius from the first. */
  swings: SheetSwing[];
  /** Every text on the sheet, in drawing order. */
  texts: string[];
}

function rectOf(path: VectorPath, metresPerPoint: number): SheetRect | null {
  if (!path.closed || path.points.length !== 4) return null;
  const xs = path.points.map((p) => p.x), ys = path.points.map((p) => p.y);
  const pt = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  // Axis-aligned: every corner is a corner of the bounds.
  const eps = 1e-6;
  if (!path.points.every((p) => (Math.abs(p.x - pt.minX) < eps || Math.abs(p.x - pt.maxX) < eps) && (Math.abs(p.y - pt.minY) < eps || Math.abs(p.y - pt.maxY) < eps))) return null;
  const w = (pt.maxX - pt.minX) * metresPerPoint, h = (pt.maxY - pt.minY) * metresPerPoint;
  return { cx: ((pt.minX + pt.maxX) / 2) * metresPerPoint, cy: ((pt.minY + pt.maxY) / 2) * metresPerPoint, long: Math.max(w, h), short: Math.min(w, h), w, h, alongX: w >= h, pt };
}
const byPlace = (a: { cx: number; cy: number }, b: { cx: number; cy: number }) => Math.round((a.cx - b.cx) * 1000) || Math.round((a.cy - b.cy) * 1000);

/** The scale bar: a horizontal line carrying six equal upward ticks from its start to its end (0 to 5). Returns the tick spacing in points. */
function scaleBarTick(paths: VectorPath[]): number {
  const eps = 1e-6;
  const lines = paths.filter((p) => p.stroked && !p.closed && p.points.length === 2);
  const found: number[] = [];
  for (const bar of lines) {
    const [a, b] = bar.points;
    if (Math.abs(a.y - b.y) > eps || b.x - a.x <= eps) continue;
    const ticks = lines
      .filter((t) => Math.abs(t.points[0].x - t.points[1].x) < eps && Math.abs(t.points[0].y - a.y) < eps && t.points[1].y > a.y + eps && t.points[0].x >= a.x - eps && t.points[0].x <= b.x + eps)
      .map((t) => t.points[0].x)
      .sort((x, y) => x - y);
    if (ticks.length !== 6 || Math.abs(ticks[0] - a.x) > eps || Math.abs(ticks[5] - b.x) > eps) continue;
    const step = (b.x - a.x) / 5;
    if (ticks.every((x, i) => Math.abs(x - (a.x + i * step)) < 1e-4)) found.push(step);
  }
  if (found.length !== 1) throw new Error(`arch-sheet-oracle: expected one scale bar, found ${found.length}`);
  return found[0];
}

/**
 * Walls and openings measured from the sheet's vectors. On this sheet a wall is
 * the only filled shape. Every solid stroked closed outline is sorted into one
 * of: a wall's own outline (the same rectangle as its fill), an opening (a
 * rectangle across a wall: its centre inside a wall), another rectangle, or
 * not a rectangle; none is dropped. Lengths are page points converted at the
 * stated scale; the scale bar is measured as well, so a sheet whose stated
 * scale and linework disagree is reported.
 */
export async function measurePlan(bytes: Uint8Array): Promise<PlanMeasure> {
  const page: PageVectors = await pdfVectors(bytes);
  const texts = page.texts.map((t) => t.text);
  const stated = texts.map((t) => /^Scale 1:(\d+)$/.exec(t)).filter((x) => x);
  if (stated.length !== 1) throw new Error(`arch-sheet-oracle: expected one "Scale 1:N" on the sheet, found ${stated.length}`);
  const statedScale = Number(stated[0]![1]);
  const metresPerPoint = statedScale / 1000 / POINTS_PER_MM;
  const joined = outlines(page.paths);
  const walls = joined.filter((p) => p.filled).map((p) => {
    const r = rectOf(p, metresPerPoint);
    if (!r) throw new Error("arch-sheet-oracle: a filled shape is not an axis-aligned rectangle");
    return r;
  }).sort(byPlace);
  const inside = (r: SheetRect, w: SheetRect) => {
    const hx = (w.alongX ? w.long : w.short) / 2 + TOLERANCE_M, hy = (w.alongX ? w.short : w.long) / 2 + TOLERANCE_M;
    return Math.abs(r.cx - w.cx) <= hx && Math.abs(r.cy - w.cy) <= hy;
  };
  // The same rectangle, the same way round: w and h, not long and short.
  const sameRect = (a: SheetRect, b: SheetRect) => Math.abs(a.cx - b.cx) < 1e-6 && Math.abs(a.cy - b.cy) < 1e-6 && Math.abs(a.w - b.w) < 1e-6 && Math.abs(a.h - b.h) < 1e-6;
  const wallOutlines: SheetRect[] = [], openings: SheetRect[] = [], others: SheetRect[] = [];
  let unreadable = 0;
  for (const p of joined.filter((p) => p.stroked && !p.filled && p.closed && p.dash.length === 0)) {
    const r = rectOf(p, metresPerPoint);
    if (!r) unreadable++;
    else if (walls.some((w) => sameRect(r, w))) wallOutlines.push(r);
    else if (walls.some((w) => inside(r, w))) openings.push(r);
    else others.push(r);
  }
  openings.sort(byPlace);
  others.sort(byPlace);
  const swings: SheetSwing[] = [];
  for (const p of joined.filter((p) => p.stroked && !p.filled && p.closed && p.dash.length > 0 && p.points.length >= 4)) {
    const [hinge, ...arc] = p.points;
    const radius = Math.hypot(arc[0].x - hinge.x, arc[0].y - hinge.y);
    if (radius < 1e-6 || !arc.every((q) => Math.abs(Math.hypot(q.x - hinge.x, q.y - hinge.y) - radius) < 1e-3)) continue;
    const metres = (q: XY) => ({ x: q.x * metresPerPoint, y: q.y * metresPerPoint });
    swings.push({ hinge: metres(hinge), closed: metres(arc[0]), open: metres(arc[arc.length - 1]) });
  }
  return { statedScale, barScale: (1000 * POINTS_PER_MM) / scaleBarTick(page.paths), walls, openings, wallOutlines, others, unreadable, swings, texts };
}

interface ExpectedRect { id: string; label: string; cx: number; cy: number; long: number; short: number; w: number; h: number }
const expectedRect = (o: Obj, label: string): ExpectedRect => ({
  id: o.id, label, cx: o.position.x, cy: -o.position.z, long: Math.max(o.size.width, o.size.depth), short: Math.min(o.size.width, o.size.depth),
  w: o.size.width, h: o.size.depth,
});
const solid = (o: Obj) => {
  if (o.provenance !== "exact") throw new Error(`arch-sheet-oracle: ${o.id} is not exact; its dashed linework is not covered`);
  return o;
};
/** Everything else the plan outlines in solid line: visible objects that are no wall, opening, room or camera. */
const drawnOthers = (objects: Obj[]) =>
  objects.filter((o) => o.visible && o.kind !== "wall" && o.kind !== "opening" && o.kind !== "camera" && o.kind !== "volume" && !/^room\b/i.test(o.role)).map(unrotated).map(solid);

/**
 * Compares a measured plan with the scene it should draw. Positions are taken
 * relative to the first wall (leftmost, then lowest), on the sheet and in the
 * scene, because where the drawing sits on the page is layout, not geometry.
 * A rectangle is compared by its centre, its long and short side, and which
 * way round it lies (`wall orientation`, `opening orientation`). Every wall
 * fill needs exactly one outline on it (`wall outline`), and every other solid
 * rectangle must be an object of the scene, drawn where the scene has it
 * (`object outline` when one is absent, `stray outline` for linework the scene
 * does not account for).
 */
export function planGeometryProblems(measured: PlanMeasure, objects: Obj[], scale = 50): Problem[] {
  const out: Problem[] = [];
  const add = (kind: string, message: string) => out.push({ kind, message });
  if (measured.statedScale !== scale) add("scale", `the sheet states 1:${measured.statedScale}, expected 1:${scale}`);
  if (Math.abs(measured.barScale - measured.statedScale) > 1e-6 * measured.statedScale)
    add("scale bar", `the scale bar measures 1:${measured.barScale.toFixed(3)}, the sheet states 1:${measured.statedScale}`);
  const walls = drawnWalls(objects).map(solid).map((o) => expectedRect(o, "wall")).sort(byPlace);
  const openings = drawnOpenings(objects).map((o) => expectedRect(o, openingKind(o))).sort(byPlace);
  if (!walls.length) throw new Error("arch-sheet-oracle: the scene has no visible wall to measure from");
  if (measured.walls.length !== walls.length) add("wall count", `${measured.walls.length} walls drawn, the scene has ${walls.length}`);
  if (measured.openings.length !== openings.length) add("opening count", `${measured.openings.length} openings drawn, the scene has ${openings.length}`);
  if (!measured.walls.length) return out;
  const from = measured.walls[0], origin = walls[0];
  const off = (v: number, w: number) => Math.abs(v - w) > TOLERANCE_M;
  const moved = (r: SheetRect, e: ExpectedRect) => off(r.cx - from.cx, e.cx - origin.cx) || off(r.cy - from.cy, e.cy - origin.cy);
  const apart = (dx: number, dy: number) => m2(Math.hypot(dx, dy));
  // Sides agree as long and short, but the rectangle lies the other way round.
  const turned = (r: SheetRect, e: ExpectedRect) => !off(r.long, e.long) && !off(r.short, e.short) && (off(r.w, e.w) || off(r.h, e.h));
  const across = (alongX: boolean) => (alongX ? "across the sheet (scene X)" : "up the sheet (scene Z)");
  const lies = (r: SheetRect, e: ExpectedRect) => `${e.id} is drawn with its long side ${across(r.alongX)}, the scene has it ${across(e.w >= e.h)}`;
  const coincide = (a: SheetRect, b: SheetRect) => Math.abs(a.cx - b.cx) < 1e-6 && Math.abs(a.cy - b.cy) < 1e-6 && Math.abs(a.w - b.w) < 1e-6 && Math.abs(a.h - b.h) < 1e-6;
  measured.walls.forEach((r, i) => {
    const n = measured.wallOutlines.filter((o) => coincide(o, r)).length;
    if (n !== 1) add("wall outline", `${walls[i]?.id ?? "an extra wall"}'s fill has ${n} outlines on it, expected 1`);
  });
  walls.forEach((e, i) => {
    const r = measured.walls[i];
    if (!r) return;
    if (off(r.long, e.long) || off(r.short, e.short)) add("wall size", `${e.id} is drawn ${m3(r.long)} × ${m3(r.short)}, the scene has ${m3(e.long)} × ${m3(e.short)}`);
    if (turned(r, e)) add("wall orientation", lies(r, e));
    if (i > 0 && moved(r, e))
      add("wall spacing", `${e.id} is drawn ${apart(r.cx - from.cx, r.cy - from.cy)} from ${origin.id}, the scene has ${apart(e.cx - origin.cx, e.cy - origin.cy)}`);
  });
  openings.forEach((e, i) => {
    const r = measured.openings[i];
    if (!r) return;
    if (off(r.long, e.long)) add(`${e.label} width`, `${e.id} is drawn ${m2(r.long)} wide, the scene has ${m2(e.long)}`);
    if (off(r.short, e.short)) add("opening depth", `${e.id} is drawn ${m3(r.short)} deep, the scene has ${m3(e.short)}`);
    if (turned(r, e)) add("opening orientation", lies(r, e));
    if (moved(r, e))
      add("opening position", `${e.id} is drawn ${apart(r.cx - from.cx, r.cy - from.cy)} from ${origin.id}, the scene has ${apart(e.cx - origin.cx, e.cy - origin.cy)}`);
  });
  // Every other solid rectangle is one object of the scene, or it is stray.
  const left = [...measured.others];
  for (const e of drawnOthers(objects).map((o) => expectedRect(o, "object"))) {
    const i = left.findIndex((r) => !moved(r, e) && !off(r.w, e.w) && !off(r.h, e.h));
    if (i < 0) add("object outline", `${e.id} is not outlined ${m3(e.w)} × ${m3(e.h)} where the scene has it`);
    else left.splice(i, 1);
  }
  for (const r of left)
    add("stray outline", `a solid rectangle ${m3(r.w)} × ${m3(r.h)} is drawn ${apart(r.cx - from.cx, r.cy - from.cy)} from ${origin.id}; it is no wall outline, opening or object of the scene`);
  if (measured.unreadable) add("stray outline", `${measured.unreadable} solid closed outline(s) are not axis-aligned rectangles`);
  return out;
}

/**
 * Door or window, hinge end and swing side, read from the drawing: a door is
 * an opening with one swing spanning its two ends, a window has none. In the
 * scene an opening's left hinge is its −X end (−Z when it runs along Z), and
 * it swings in towards +Z (+X when it runs along Z); `params.hinge: "right"`
 * and `params.swing: "out"` are the other end and side. Positions are relative
 * to the first wall, as in `planGeometryProblems`. Kinds: `opening type`,
 * `door hinge`, `door swing`, `stray swing`.
 */
export function planSwingProblems(measured: PlanMeasure, objects: Obj[]): Problem[] {
  const out: Problem[] = [];
  const add = (kind: string, message: string) => out.push({ kind, message });
  const walls = drawnWalls(objects).map((o) => expectedRect(o, "wall")).sort(byPlace);
  if (!walls.length || !measured.walls.length) throw new Error("arch-sheet-oracle: no wall to measure door swings from");
  const from = measured.walls[0], origin = walls[0];
  const at = (a: XY, b: XY) => Math.abs(a.x - b.x) <= TOLERANCE_M && Math.abs(a.y - b.y) <= TOLERANCE_M;
  const minus = (a: XY, b: XY) => ({ x: a.x - b.x, y: a.y - b.y });
  const swings = measured.swings.map((s) => ({ hinge: minus(s.hinge, { x: from.cx, y: from.cy }), closed: minus(s.closed, { x: from.cx, y: from.cy }), open: minus(s.open, { x: from.cx, y: from.cy }), claimed: false }));
  for (const o of drawnOpenings(objects)) {
    const kind = openingKind(o), p = o.params as { hinge?: unknown; swing?: unknown };
    const alongX = o.size.width >= o.size.depth, long = alongX ? o.size.width : o.size.depth;
    const centre = { x: o.position.x - origin.cx, y: -o.position.z - origin.cy };
    // Sheet directions: scene +X is right, scene +Z is down.
    const dir = alongX ? { x: 1, y: 0 } : { x: 0, y: -1 }, normal = alongX ? { x: 0, y: -1 } : { x: 1, y: 0 };
    const start = { x: centre.x - (dir.x * long) / 2, y: centre.y - (dir.y * long) / 2 }, end = { x: centre.x + (dir.x * long) / 2, y: centre.y + (dir.y * long) / 2 };
    const spanning = swings.filter((s) => (at(s.hinge, start) && at(s.closed, end)) || (at(s.hinge, end) && at(s.closed, start)));
    for (const s of spanning) s.claimed = true;
    if (kind === "window") {
      if (spanning.length) add("opening type", `${o.id} is a window in the scene and is drawn with a door swing`);
      continue;
    }
    if (!spanning.length) { add("opening type", `${o.id} is a door in the scene and is drawn without a door swing`); continue; }
    if (spanning.length > 1) { add("door swing", `${o.id} is drawn with ${spanning.length} door swings`); continue; }
    const s = spanning[0], right = p.hinge === "right", side = p.swing === "out" ? -1 : 1;
    if (!at(s.hinge, right ? end : start)) add("door hinge", `${o.id} is drawn hinged at its ${right ? "left" : "right"} end, the scene has ${right ? "right" : "left"}`);
    if (!at(minus(s.open, s.hinge), { x: normal.x * side * long, y: normal.y * side * long })) add("door swing", `${o.id} is not drawn swinging ${side > 0 ? "in" : "out"}, as the scene has it`);
  }
  const stray = swings.filter((s) => !s.claimed).length;
  if (stray) add("stray swing", `${stray} door swing(s) span no opening of the scene`);
  return out;
}

/** The sheet's label, from its text alone: the units and the source take in the subtitle. */
export function planLabelProblems(texts: string[], source: string, units = "metres"): Problem[] {
  const want = `Units: ${units} · Source: ${source}`;
  // The standard PDF fonts are WinAnsi: the middle dot is one byte, 0xB7.
  const labels = texts.filter((t) => t.includes("Source: "));
  if (labels.length !== 1) return [{ kind: "source label", message: `expected one line stating the source, found ${labels.length}` }];
  // The subtitle's parts are separated by " · ". Its last two, whole, are the units and the source,
  // and nothing before them states either again.
  const line = labels[0], tail = ` · ${want}`;
  if (line.endsWith(tail) && !/Units:|Source:/.test(line.slice(0, -tail.length))) return [];
  const sourceAt = line.indexOf(" · Source: ");
  const before = sourceAt < 0 ? -1 : line.lastIndexOf(" · ", sourceAt - 1);
  const said = before < 0 ? line : line.slice(before + 3);
  return [{ kind: "source label", message: `the sheet says "${said}", expected "${want}"` }];
}

// ---- Opening schedule ------------------------------------------------------

/** The 17 columns of bim/opening-schedule.csv, written out here and not imported. */
export const SCHEDULE_COLUMNS = [
  "Opening ID", "Opening", "Type", "Host wall ID", "Host wall", "Width (m)", "Height (m)", "Bottom (m)", "Head (m)",
  "Hinge", "Swing", "X (m)", "Z (m)", "Yaw (deg)", "Fit", "Provenance", "Source",
] as const;
export type ScheduleRow = Record<(typeof SCHEDULE_COLUMNS)[number], string>;

/** A number as a schedule cell: at most six decimals, no trailing zeros. */
const cellNumber = (v: number) => {
  const r = Math.round(v * 1e6) / 1e6;
  return String(r === 0 ? 0 : r);
};

/**
 * The rows the schedule must hold for these objects and this source label, in
 * file order (host wall ID, then opening ID). `Fit` is stated only for an
 * opening that lies wholly inside its host wall (flush counts as inside); how
 * far outside still reads as inside is the writer's tolerance, not decided here.
 */
export function expectedScheduleRows(objects: Obj[], source: string): ScheduleRow[] {
  const visible = new Map(objects.filter((o) => o.visible).map((o) => [o.id, o]));
  return drawnOpenings(objects)
    .sort((a, b) => ((a.parentId ?? "") < (b.parentId ?? "") ? -1 : (a.parentId ?? "") > (b.parentId ?? "") ? 1 : a.id < b.id ? -1 : 1))
    .map((o) => {
      const host = o.parentId ? visible.get(o.parentId) : undefined;
      if (!host || host.kind !== "wall") throw new Error(`arch-sheet-oracle: ${o.id} has no visible host wall; that case is not covered`);
      unrotated(host);
      // Room left on each axis (negative: outside). Along the wall and vertically the whole opening
      // must be in the wall; across the wall's thickness, its centre.
      const thin = host.size.width < host.size.depth ? "x" : "z";
      const half = (b: Obj, axis: "x" | "y" | "z") => (axis === "x" ? b.size.width : axis === "y" ? b.size.height : b.size.depth) / 2;
      const room = (["x", "y", "z"] as const).map((axis) => half(host, axis) - Math.abs(o.position[axis] - host.position[axis]) - (axis === thin ? 0 : half(o, axis)));
      if (Math.min(...room) < -1e-9) throw new Error(`arch-sheet-oracle: ${o.id} is not wholly inside ${host.id}; Fit is not derived for that case`);
      const kind = openingKind(o), door = kind === "door";
      const p = o.params as { hinge?: string; swing?: string };
      const bottom = o.position.y - o.size.height / 2;
      return {
        "Opening ID": o.id, Opening: o.name, Type: kind, "Host wall ID": host.id, "Host wall": host.name,
        "Width (m)": cellNumber(Math.max(o.size.width, o.size.depth)), "Height (m)": cellNumber(o.size.height),
        "Bottom (m)": cellNumber(bottom), "Head (m)": cellNumber(bottom + o.size.height),
        Hinge: door ? p.hinge ?? "left (default)" : "", Swing: door ? p.swing ?? "in (default)" : "",
        "X (m)": cellNumber(o.position.x), "Z (m)": cellNumber(o.position.z), "Yaw (deg)": cellNumber(o.rotation.y),
        Fit: "within host wall", Provenance: o.provenance === "exact" ? "exact" : "visual only", Source: source,
      };
    });
}

/** RFC 4180 records: quoted cells, doubled quotes, CRLF or LF. Written here so the schedule is not read by the product's own parser. */
export function csvRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [], cell = "", quoted = false, any = false;
  const endCell = () => { record.push(cell); cell = ""; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    any = true;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") endCell();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endCell();
      records.push(record);
      record = [];
      any = false;
    } else cell += ch;
  }
  if (any) { endCell(); records.push(record); }
  return records;
}

/**
 * Compares a stored schedule with the expected rows: the header, every cell of
 * every expected row, and the rows themselves. Kinds: `header`, `row width`,
 * `repeated row`, `missing row`, `extra row`, `cell` (one per wrong cell, the
 * message naming the opening and the column) and `row order`.
 */
export function scheduleProblems(csvText: string, expected: ScheduleRow[]): Problem[] {
  const out: Problem[] = [];
  const add = (kind: string, message: string) => out.push({ kind, message });
  const [header = [], ...body] = csvRecords(csvText);
  if (header.length !== SCHEDULE_COLUMNS.length || header.some((h, i) => h !== SCHEDULE_COLUMNS[i])) {
    add("header", `the header is ${JSON.stringify(header)}`);
    return out;
  }
  const rows = new Map<string, string[]>();
  body.forEach((r, i) => {
    if (r.length !== SCHEDULE_COLUMNS.length) return add("row width", `row ${i + 1} has ${r.length} cells, expected ${SCHEDULE_COLUMNS.length}`);
    if (rows.has(r[0])) return add("repeated row", `${r[0]} has more than one row (row ${i + 1})`);
    rows.set(r[0], r);
  });
  const want = new Set(expected.map((e) => e["Opening ID"]));
  if (want.size !== expected.length) throw new Error("arch-sheet-oracle: the expected rows repeat an opening ID");
  for (const e of expected) {
    const got = rows.get(e["Opening ID"]);
    if (!got) { add("missing row", `${e["Opening ID"]} has no row`); continue; }
    SCHEDULE_COLUMNS.forEach((column, i) => {
      if (got[i] !== e[column]) add("cell", `${e["Opening ID"]} · ${column}: the schedule says "${got[i]}", the scene gives "${e[column]}"`);
    });
  }
  for (const id of rows.keys()) if (!want.has(id)) add("extra row", `${id} is not an opening of the scene`);
  const order = [...rows.keys()].filter((id) => want.has(id)), wanted = expected.map((e) => e["Opening ID"]).filter((id) => rows.has(id));
  if (order.join("\n") !== wanted.join("\n")) add("row order", `rows are ordered ${order.join(", ")}; expected ${wanted.join(", ")}`);
  return out;
}

// ---- Altered copies of a stored schedule -----------------------------------

const csvLine = (cells: string[]) => cells.map((c) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",");
/** A stored schedule with its data records changed by `edit`; the header is kept. */
export function editSchedule(csvText: string, edit: (records: string[][]) => string[][]): string {
  const [header, ...body] = csvRecords(csvText);
  return [header, ...edit(body.map((r) => [...r]))].map(csvLine).join("\r\n") + "\r\n";
}
