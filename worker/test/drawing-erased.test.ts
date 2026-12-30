/** #1231: what was erased isn't in the saved strokes, and the picture they paint is the same. */
import { describe, expect, it } from "vitest";
import { drawingDocument, DRAWING_SIZE, drawingDocumentSchema, MAX_DRAWING_ACTIONS, type DrawAction } from "../../shared/drawing/document";

type P = { x: number; y: number };
const pen = (...points: [number, number][]): DrawAction => ({ type: "path", points: points.map(([x, y]) => ({ x, y })), endPoint: { x: points[0][0], y: points[0][1] }, color: "#112233", strokeWidth: 4, erase: false });
const eraser = (width: number, ...points: [number, number][]): DrawAction => ({ ...pen(...points), color: "#ffffff", strokeWidth: width, erase: true });
const saved = (...actions: DrawAction[]) => { const made = drawingDocument(actions, null); expect(drawingDocumentSchema.safeParse(made).success).toBe(true); return made.actions; };

/** Its own painter: the distance to each shape is worked out from its formula, not from the code under test. */
const near = (p: P, a: P, b: P) => { const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0; return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy); };
function distance(p: P, { type, points, endPoint: e }: DrawAction): number {
  const [a] = points;
  if (type === "path") return Math.min(...points.map((q, i) => near(p, points[Math.max(0, i - 1)], q)));
  if (type === "line") return near(p, a, e!);
  if (type === "circle") return Math.abs(Math.hypot(p.x - a.x, p.y - a.y) - Math.hypot(e!.x - a.x, e!.y - a.y));
  const b = { x: e!.x, y: a.y }, d = { x: a.x, y: e!.y };
  return Math.min(near(p, a, b), near(p, b, e!), near(p, e!, d), near(p, d, a));
}
/** The colour at a place, or null. A place within 0.3 px of an edge can go either way after rounding, so it is "edge". */
function colour(p: P, actions: DrawAction[]): string | null {
  let c: string | null = null, edge = false;
  for (const a of actions) {
    const d = distance(p, a) - a.strokeWidth / 2;
    if (Math.abs(d) < 0.3) edge = true;
    else if (d < 0) { c = a.erase ? null : a.color; edge = false; }
  }
  return edge ? "edge" : c;
}
function same(before: DrawAction[], after: DrawAction[], step = 7) {
  let seen = 0;
  for (let y = 0.5; y < DRAWING_SIZE.height; y += step) for (let x = 0.5; x < DRAWING_SIZE.width; x += step) {
    const a = colour({ x, y }, before), b = colour({ x, y }, after);
    if (a === "edge" || b === "edge") continue;
    if (a !== null) seen++;
    if (a !== b) throw new Error(`${x},${y}: ${a} became ${b}`);
  }
  return seen;
}

describe("what the eraser removed", () => {
  it("is gone when all of a stroke was erased, and so is the eraser", () => {
    expect(saved(pen([100, 100], [300, 100]), eraser(20, [90, 100], [310, 100]))).toEqual([]);
    expect(JSON.stringify(saved(pen([10, 10], [20, 10]), pen([100, 100], [300, 100]), eraser(20, [90, 100], [310, 100])))).not.toMatch(/"x":(1|3)00/);
  });
  it("is cut out of a stroke, also where it began", () => {
    const left = saved(pen([100, 100], [500, 100]), eraser(20, [80, 100], [300, 100]));
    expect(left.map((a) => !!a.erase)).toEqual([false, true]);
    expect(left[0].points[0].x).toBeGreaterThan(300);
    expect(left[0]).not.toHaveProperty("endPoint");
    // The rest of the eraser stroke is only beside the ink that is left.
    expect(left[1].points[0].x).toBeGreaterThan(280);
    const middle = saved(pen([100, 100], [500, 100]), eraser(20, [300, 50], [300, 150]));
    expect(middle.filter((a) => !a.erase).map((a) => [a.points[0].x, a.points.at(-1)!.x].map(Math.round))).toEqual([[100, 293], [307, 500]]);
  });
  it("is found when several strokes erased a wide one together, and not when a line of it is left", () => {
    const wide = { ...pen([100, 100], [300, 100]), strokeWidth: 20 }, rub = (y: number) => eraser(12, [80, y], [320, y]);
    expect(saved(wide, rub(90), rub(100), rub(110))).toEqual([]);
    expect(saved(wide, rub(88), rub(112)).filter((a) => !a.erase)).toHaveLength(1);
  });
  it("does not take ink that was drawn afterwards, or was only covered by other ink", () => {
    const later = pen([100, 100], [300, 100]);
    expect(saved(eraser(20, [90, 100], [310, 100]), later)).toEqual([later]);
    const over = { ...later, strokeWidth: 20, color: "#445566" };
    expect(saved(later, over)).toEqual([later, over]);
  });
  it("leaves a shape that was not touched as the shape it is", () => {
    const box: DrawAction = { type: "rectangle", points: [{ x: 400, y: 300 }], endPoint: { x: 500, y: 400 }, color: "#112233", strokeWidth: 3 };
    const ring: DrawAction = { ...box, type: "circle", points: [{ x: 5, y: 5 }], endPoint: { x: 60, y: 5 } };
    expect(saved(box, ring, pen([100, 100], [200, 100]), eraser(20, [90, 100], [210, 100]))).toEqual([box, ring]);
  });
  it("keeps a cut circle that passes the edge of the sheet", () => {
    const ring: DrawAction = { type: "circle", points: [{ x: 10, y: 300 }], endPoint: { x: 160, y: 300 }, color: "#112233", strokeWidth: 20 }, rub = eraser(40, [160, 260], [160, 340]);
    const left = saved(ring, rub);
    expect(left.length).toBeGreaterThan(1);
    expect(same([ring, rub], left, 3)).toBeGreaterThan(100);
  });
  it("never changes the picture, and leaves nothing that is wholly erased (60 made-up drawings)", () => {
    let state = 7, cut = 0;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647, at = () => ({ x: Math.round(random() * 8000) / 10, y: Math.round(random() * 6000) / 10 });
    for (let n = 0; n < 60; n++) {
      const actions = Array.from({ length: 8 }, (): DrawAction => {
        const erase = random() < 0.45, type = erase ? "path" : (["path", "line", "rectangle", "circle"] as const)[Math.floor(random() * 4)], start = at(), width = 1 + Math.floor(random() * 20);
        return { type, points: type === "path" ? [start, ...Array.from({ length: 6 }, at)] : [start], endPoint: type === "path" ? start : at(), color: ["#112233", "#445566"][Math.floor(random() * 2)], strokeWidth: erase ? width * 3 : width, erase };
      });
      const left = saved(...actions);
      same(actions, left, 23);
      if (JSON.stringify(left) !== JSON.stringify(actions)) cut++;
      // No point that was kept lies well inside something that was erased later.
      left.forEach((a, i) => {
        if (a.erase || a.type !== "path") return;
        const later = left.slice(i + 1).filter((b) => b.erase);
        if (a.points.some((p) => later.some((b) => distance(p, b) < b.strokeWidth / 2 - a.strokeWidth / 2 - 3))) throw new Error(`drawing ${n} kept something erased`);
      });
    }
    expect(cut).toBeGreaterThan(30);
  });
  it("takes a drawing at the limits in a moment", () => {
    const scribble = (erase: boolean) => Array.from({ length: 60 }, (_, i) => (erase ? eraser : (_w: number, ...p: [number, number][]) => pen(...p))(60, ...Array.from({ length: 400 }, (_, k): [number, number] => [(k * 7 + i) % 800, (k * 3 + i * 10) % 600])));
    const start = Date.now();
    saved(...scribble(false), ...scribble(true));
    expect(Date.now() - start).toBeLessThan(5000);
  });
  it("takes thousands of short strokes in a moment", () => {
    // Each eraser stroke covers the pen stroke before it, so nothing is left.
    const strokes = Array.from({ length: MAX_DRAWING_ACTIONS }, (_, i) => {
      const x = (i >> 1) * 37 % 780 + 5, y = (i >> 1) * 53 % 580 + 5;
      return i % 2 ? eraser(12, [x, y], [x + 6, y + 4]) : pen([x, y], [x + 6, y + 4]);
    });
    const start = Date.now();
    expect(saved(...strokes)).toEqual([]);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
