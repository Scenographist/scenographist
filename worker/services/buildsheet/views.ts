/**
 * The build sheet's views as shapes in metres for the shared pdf-lib writer
 * (shared/export/drawing.ts): front, side (stepped profile) and plan views at
 * the drawing scale, and an isometric of the exact primitives. Gaps and label
 * offsets are fixed on paper, so they are converted to metres at the scale.
 */
import { formatWorkshopLength, type DisplayUnits } from "../../../shared/units";
import type { Point, Shape } from "../../../shared/export/drawing";
import type { Primitive } from "./templates";

export interface ViewInput {
  overall: { width: number; depth: number; height: number };
  profile: Array<[number, number]>;
  primitives: Primitive[];
  /** Dimension key to label text (mm, with " *" when unchecked). */
  labels?: Record<string, string>;
  displayUnits?: DisplayUnits;
}

const rect = (x0: number, y0: number, x1: number, y1: number): Shape => ({
  type: "poly",
  closed: true,
  width: 1,
  points: [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ],
});
const seg = (a: Point, b: Point, width = 0.5): Shape => ({ type: "poly", points: [a, b], width });

export function viewShapes(v: ViewInput, scale: number): Shape[] {
  const { width: W, depth: D, height: H } = v.overall;
  const paper = (mm: number) => (mm * scale) / 1000; // paper mm -> drawing metres
  const gap = paper(20);
  const label = (key: string) => v.labels?.[key] ?? "";
  const shapes: Shape[] = [];
  const text = (x: number, y: number, t: string, size = 8) => shapes.push({ type: "text", at: { x, y }, text: t, size });

  // Front view: origin at bottom-left; nosing lines where the profile steps.
  const ys = Array.from(new Set(v.profile.map(([, y]) => y))).filter((y) => y > 1e-9 && y < H - 1e-9);
  const zs = Array.from(new Set(v.profile.map(([z]) => z))).filter((z) => z > 1e-9 && z < D - 1e-9);
  shapes.push(rect(0, 0, W, H));
  for (const y of ys) shapes.push(seg({ x: 0, y }, { x: W, y }));
  text(0, H + paper(9), "FRONT", 9);
  shapes.push(seg({ x: 0, y: H + paper(3) }, { x: W, y: H + paper(3) }, 0.3));
  text(0, H + paper(4.5), `W ${label("overall_width")}`);
  shapes.push(seg({ x: -paper(4), y: 0 }, { x: -paper(4), y: H }, 0.3));
  text(-paper(4), -paper(5), `H ${label("overall_height")}`);

  // Side view: the profile, front of the piece at the left.
  const sx = W + gap;
  const profile = v.profile.length
    ? v.profile
    : ([
        [0, 0],
        [0, H],
        [D, H],
        [D, 0],
      ] as Array<[number, number]>);
  shapes.push({ type: "poly", closed: true, width: 1, points: profile.map(([z, y]) => ({ x: sx + z, y })) });
  text(sx, H + paper(9), "SIDE", 9);
  shapes.push(seg({ x: sx, y: -paper(4) }, { x: sx + D, y: -paper(4) }, 0.3));
  text(sx, -paper(9), `D ${label("overall_depth")}`);
  const notes = ["deck_thickness", "tread_depth", "riser_height", "thickness"].filter((k) => label(k));
  notes.forEach((k, i) => text(sx, -paper(15 + 5 * i), `${k.replace(/_/g, " ")}: ${label(k)}`));

  // Plan view below the front view, front of the piece at the bottom.
  const py = -gap - D;
  shapes.push(rect(0, py, W, py + D));
  for (const z of zs) shapes.push(seg({ x: 0, y: py + z }, { x: W, y: py + z }));
  text(0, py + D + paper(3), "PLAN", 9);

  // Isometric of the primitives below the side view's notes. It is pictorial,
  // shrunk to fit beside the plan, and labelled not to scale when shrunk.
  const cos = Math.cos(Math.PI / 6),
    sin = Math.sin(Math.PI / 6);
  const top = -paper(15 + 5 * notes.length + 6);
  const isoW = (W + D) * cos,
    isoH = H + (W + D) * sin;
  const f = Math.min(1, D / isoW, Math.max(top - py, 1e-6) / isoH);
  const uMin = (-W / 2 - D) * cos,
    vMax = H + (W / 2 + D) * sin;
  const iso = (x: number, y: number, z: number): Point => ({
    x: sx + f * ((x - z) * cos - uMin),
    y: top - f * (vMax - (y + (x + z) * sin)),
  });
  text(sx, top + paper(2), f < 1 ? "ISOMETRIC (not to scale)" : "ISOMETRIC", 9);
  const prims = v.primitives.length
    ? v.primitives
    : [{ name: "", center: { x: 0, y: H / 2, z: D / 2 }, size: { width: W, depth: D, height: H } }];
  for (const p of prims) {
    const [x0, x1] = [p.center.x - p.size.width / 2, p.center.x + p.size.width / 2];
    const [y0, y1] = [p.center.y - p.size.height / 2, p.center.y + p.size.height / 2];
    const [z0, z1] = [p.center.z - p.size.depth / 2, p.center.z + p.size.depth / 2];
    const edges: Array<[[number, number, number], [number, number, number]]> = [
      [[x0, y0, z0], [x1, y0, z0]], [[x0, y1, z0], [x1, y1, z0]], [[x0, y0, z1], [x1, y0, z1]], [[x0, y1, z1], [x1, y1, z1]],
      [[x0, y0, z0], [x0, y1, z0]], [[x1, y0, z0], [x1, y1, z0]], [[x0, y0, z1], [x0, y1, z1]], [[x1, y0, z1], [x1, y1, z1]],
      [[x0, y0, z0], [x0, y0, z1]], [[x1, y0, z0], [x1, y0, z1]], [[x0, y1, z0], [x0, y1, z1]], [[x1, y1, z0], [x1, y1, z1]],
    ];
    for (const [a, b] of edges) shapes.push(seg(iso(...a), iso(...b), 0.4));
  }
  return shapes;
}

export interface ExplodedInput {
  displayUnits?: DisplayUnits;
  primitives: Primitive[];
  overall: { width: number; depth: number; height: number };
  parts: Array<{ partNo: number; name: string; quantity: number; lengthM: number; widthM: number; thicknessM: number; material: string }>;
}

/**
 * Exploded view for the PDF (#33), matching the on-screen view: an isometric
 * of the exact primitives pulled apart vertically, and every cut-list part
 * laid flat at the drawing scale with a numbered balloon (part number and
 * quantity) that matches the cut list. The pull-apart spacing is fixed on
 * paper and is not a dimension; the flat parts are to scale.
 */
export function explodedShapes(v: ExplodedInput, scale: number): Shape[] {
  const paper = (mm: number) => (mm * scale) / 1000;
  const shapes: Shape[] = [];
  const text = (x: number, y: number, t: string, size = 8) => shapes.push({ type: "text", at: { x, y }, text: t, size });
  const { width: W, depth: D, height: H } = v.overall;
  const cos = Math.cos(Math.PI / 6),
    sin = Math.sin(Math.PI / 6);

  // Assembly: primitives pulled apart along the axis their centres spread
  // most (a platform's deck lifts off its frame; a stair's steps separate
  // along the run), one fixed paper step per primitive.
  const base = v.primitives.length
    ? v.primitives
    : [{ name: "", center: { x: 0, y: H / 2, z: D / 2 }, size: { width: W, depth: D, height: H } }];
  const spread = (k: "x" | "y" | "z") => Math.max(...base.map((p) => p.center[k])) - Math.min(...base.map((p) => p.center[k]));
  const axis = (["y", "z", "x"] as const).reduce((best, k) => (spread(k) > spread(best) + 1e-9 ? k : best), "y" as "x" | "y" | "z");
  const prims = base.slice().sort((a, b) => a.center[axis] - b.center[axis]);
  const lift = paper(12);
  const iso = (x: number, y: number, z: number): Point => ({ x: (x - z) * cos, y: y + (x + z) * sin });
  prims.forEach((p, i) => {
    const off = { x: 0, y: 0, z: 0, [axis]: i * lift };
    const [x0, x1] = [p.center.x - p.size.width / 2 + off.x, p.center.x + p.size.width / 2 + off.x];
    const [y0, y1] = [p.center.y - p.size.height / 2 + off.y, p.center.y + p.size.height / 2 + off.y];
    const [z0, z1] = [p.center.z - p.size.depth / 2 + off.z, p.center.z + p.size.depth / 2 + off.z];
    const edges: Array<[[number, number, number], [number, number, number]]> = [
      [[x0, y0, z0], [x1, y0, z0]], [[x0, y1, z0], [x1, y1, z0]], [[x0, y0, z1], [x1, y0, z1]], [[x0, y1, z1], [x1, y1, z1]],
      [[x0, y0, z0], [x0, y1, z0]], [[x1, y0, z0], [x1, y1, z0]], [[x0, y0, z1], [x0, y1, z1]], [[x1, y0, z1], [x1, y1, z1]],
      [[x0, y0, z0], [x0, y0, z1]], [[x1, y0, z0], [x1, y0, z1]], [[x0, y1, z0], [x0, y1, z1]], [[x1, y1, z0], [x1, y1, z1]],
    ];
    for (const [a, b] of edges) shapes.push(seg(iso(...a), iso(...b), 0.4));
    if (p.name) {
      const at = iso(x1, (y0 + y1) / 2, z0);
      shapes.push(seg(at, { x: at.x + paper(6), y: at.y }, 0.3));
      text(at.x + paper(7), at.y - paper(1), p.name, 7);
    }
  });
  const pulled = (prims.length - 1) * lift;
  const isoTop = H + (axis === "y" ? pulled : 0) + (W / 2 + D + (axis === "y" ? 0 : pulled)) * sin;
  const isoLeft = (-W / 2 - D - (axis === "z" ? pulled : 0)) * cos;
  text(isoLeft, isoTop + paper(8), "EXPLODED ASSEMBLY (isometric; layer spacing is not a dimension)", 9);

  // Parts laid flat below the assembly, in cut-list order, wrapping into rows
  // no wider than the assembly (or 4 m of drawing, whichever is wider).
  const rowWidth = Math.max((W + D + pulled) * cos, 4);
  const gap = paper(12);
  let x = isoLeft,
    y = -(W / 2) * sin - paper(30),
    rowHeight = 0;
  text(isoLeft, y + paper(10), "PARTS LAID FLAT (to scale; numbers match the cut list)", 9);
  for (const part of v.parts) {
    const L = part.lengthM,
      Wd = part.widthM;
    if (x > isoLeft && x + L > isoLeft + rowWidth) {
      x = isoLeft;
      y -= rowHeight + gap + paper(10);
      rowHeight = 0;
    }
    shapes.push(rect(x, y - Wd, x + L, y));
    // Balloon: a circle of 3.5 mm on paper with the part number, then quantity.
    const r = paper(3.5),
      c = { x: x + r, y: y + r + paper(1.5) };
    shapes.push({
      type: "poly",
      closed: true,
      width: 0.4,
      points: Array.from({ length: 20 }, (_, k) => ({
        x: c.x + r * Math.cos((2 * Math.PI * k) / 20),
        y: c.y + r * Math.sin((2 * Math.PI * k) / 20),
      })),
    });
    text(c.x - paper(1.2 * String(part.partNo).length), c.y - paper(1.2), String(part.partNo), 7);
    const dim = (m: number) => formatWorkshopLength(m, v.displayUnits);
    text(c.x + r + paper(1.5), c.y - paper(1.2), `x${part.quantity}  ${dim(L)} x ${dim(Wd)} x ${dim(part.thicknessM)}  ${part.material}`, 6);
    x += Math.max(L, paper(70)) + gap;
    rowHeight = Math.max(rowHeight, Wd);
  }
  return shapes;
}
