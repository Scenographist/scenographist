/**
 * The build sheet's views as shapes in metres for the shared pdf-lib writer
 * (shared/export/drawing.ts): front, side (stepped profile) and plan views at
 * the drawing scale, and an isometric of the exact primitives. Gaps and label
 * offsets are fixed on paper, so they are converted to metres at the scale.
 */
import type { Point, Shape } from "../../../shared/export/drawing";
import type { Primitive } from "./templates";

export interface ViewInput {
  overall: { width: number; depth: number; height: number };
  profile: Array<[number, number]>;
  primitives: Primitive[];
  /** Dimension key to label text (mm, with " *" when unchecked). */
  labels?: Record<string, string>;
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
