// Plan, section and table serialisers for the lens exports (#15, #16). Pure:
// handoff-packages (#20) calls the same functions from the queue consumer.
import { displayUnitsFor, formatLengthIn } from "../units";
import type { Scene, SceneObject } from "../scene";
import { footprint } from "../lens/geometry";
import { cameraOptics, frustumCorners } from "../lens/film/optics";
import { filmSettings, type CameraParams } from "../lens/film/schema";
import type { FixtureParams, LightingPositionParams } from "../lens/stage/schema";
import { dimensionStrings, planOpenings, planRooms, planWalls, sectionCut } from "../lens/arch/plan";
import { formatArea } from "../units";
import { drawingPdf, extent, provenanceMark, tablePdf, type PaperSize, type Shape } from "./drawing";

const GREY: [number, number, number] = [0.25, 0.25, 0.25];
const ACCENT: [number, number, number] = [0.1, 0.55, 0.4];
const toPlan = (p: { x: number; z: number }) => ({ x: p.x, y: -p.z });
/** Every visible object as its plan footprint; generated objects dashed. */
export function objectShapes(objects: SceneObject[]): Shape[] {
  return objects
    .filter((o) => o.visible && o.kind !== "camera" && o.kind !== "cable")
    .flatMap((o): Shape[] => [
      {
        type: "poly",
        points: footprint(o).map(toPlan),
        closed: true,
        dash: o.provenance === "visual only" ? [1.5, 1] : undefined,
        colour: GREY,
      },
      { type: "text", at: toPlan(o.position), text: o.name, size: 6 },
    ]);
}
function boundsShape(scene: Scene): Shape {
  const w = scene.bounds.width / 2,
    d = scene.bounds.depth / 2;
  return {
    type: "poly",
    points: [
      { x: -w, y: -d },
      { x: w, y: -d },
      { x: w, y: d },
      { x: -w, y: d },
    ],
    closed: true,
    colour: [0.6, 0.6, 0.6],
    width: 0.3,
  };
}
const drawn = (scene: Scene) => scene.objects.filter((o) => o.visible);
export function filmPlanShapes(scene: Scene, selectedCamera?: string): Shape[] {
  const shapes: Shape[] = [boundsShape(scene), ...objectShapes(scene.objects)];
  for (const cam of scene.objects.filter((o) => o.kind === "camera")) {
    const p = cam.params as CameraParams;
    const reach = Math.min(p.focusDistance, 30);
    const corners = frustumCorners(cam, p, reach);
    // Plan frustum: the horizontal edges at camera height.
    const left = { x: (corners[0].x + corners[3].x) / 2, z: (corners[0].z + corners[3].z) / 2 },
      right = { x: (corners[1].x + corners[2].x) / 2, z: (corners[1].z + corners[2].z) / 2 };
    const colour = cam.id === selectedCamera ? ACCENT : GREY;
    shapes.push(
      { type: "poly", points: [toPlan(cam.position), toPlan(left), toPlan(right)], closed: true, colour, width: 0.5 },
      { type: "poly", points: [toPlan(cam.position), toPlan({ x: (left.x + right.x) / 2, z: (left.z + right.z) / 2 })],
        dash: [1.5, 1], colour, width: 0.35 },
      {
        type: "text",
        at: toPlan(cam.position),
        text: `${cam.name} ${p.focalLength}mm ${cameraOptics(p).horizontal.toFixed(1)}deg h ${formatLengthIn(cam.position.y, displayUnitsFor(scene), 2)}`,
        size: 6,
        colour,
      },
    );
  }
  return shapes;
}
export function filmPlanPdf(scene: Scene, selectedCamera?: string, scale = 100, paper?: PaperSize, date?: string) {
  return drawingPdf({
    ...(paper ? { paper } : {}),
    date,
    title: `${scene.title} — camera plan`,
    subtitle: `Frustums drawn to scale at each camera's focus distance (max ${formatLengthIn(30, displayUnitsFor(scene))})`,
    scale,
    units: displayUnitsFor(scene),
    shapes: filmPlanShapes(scene, selectedCamera),
    mark: provenanceMark(drawn(scene)),
  });
}
export function shotListRows(scene: Scene) {
  const cams = new Map(scene.objects.map((o) => [o.id, o.name]));
  return filmSettings(scene).shots.map((s) => [
    String(s.number),
    s.size,
    `${s.lens} mm`,
    formatLengthIn(s.cameraHeight, displayUnitsFor(scene), 2),
    s.movement,
    cams.get(s.cameraId) ?? "",
    s.notes,
  ]);
}
export function shotListPdf(scene: Scene, thumbnails?: (Uint8Array | null)[], date?: string) {
  return tablePdf({
    date,
    title: `${scene.title} — shot list`,
    subtitle: `${filmSettings(scene).shots.length} shots`,
    columns: ["Shot", "Size", "Lens", "Height", "Movement", "Camera", "Notes"],
    rows: shotListRows(scene),
    images: thumbnails,
    mark: provenanceMark(drawn(scene)),
  });
}
function settingLine(scene: Scene) {
  const v = (scene.settings.blockout as { settingLine?: unknown } | undefined)?.settingLine;
  return typeof v === "number" ? v : 0;
}
function centreLine(scene: Scene) {
  const v = (scene.settings.blockout as { centreLine?: unknown } | undefined)?.centreLine;
  return typeof v === "number" ? v : 0;
}
/** Ground plan with CL and SL (from #7's scene.settings.blockout, 0 until set). */
export function stagePlanShapes(scene: Scene): Shape[] {
  const w = scene.bounds.width / 2 + 1,
    d = scene.bounds.depth / 2 + 1;
  const cl = centreLine(scene),
    sl = settingLine(scene);
  const shapes: Shape[] = [
    boundsShape(scene),
    ...objectShapes(scene.objects.filter((o) => o.kind !== "fixture")),
    { type: "poly", points: [{ x: cl, y: -d }, { x: cl, y: d }], dash: [4, 1, 1, 1] },
    { type: "text", at: { x: cl + 0.1, y: d }, text: "CL", size: 8 },
    { type: "poly", points: [{ x: -w, y: -sl }, { x: w, y: -sl }], dash: [4, 1, 1, 1] },
    { type: "text", at: { x: w, y: -sl + 0.1 }, text: "SL", size: 8 },
  ];
  const bars = new Map(scene.objects.filter((o) => o.kind === "lighting_position").map((o) => [o.id, o]));
  for (const f of scene.objects.filter((o) => o.kind === "fixture" && o.visible)) {
    const p = f.params as FixtureParams;
    const at = f.position;
    const r = 0.15;
    shapes.push(
      { type: "poly", points: [{ x: at.x - r, y: -at.z - r }, { x: at.x + r, y: -at.z - r }, { x: at.x + r, y: -at.z + r }, { x: at.x - r, y: -at.z + r }], closed: true },
      { type: "text", at: { x: at.x - r, y: -at.z + r + 0.05 }, text: String(p.channel), size: 5 },
    );
  }
  for (const bar of Array.from(bars.values()))
    shapes.push({ type: "text", at: { x: bar.position.x + (bar.params as LightingPositionParams).length / 2 + 0.2, y: -bar.position.z }, text: (bar.params as LightingPositionParams).label, size: 7 });
  return shapes;
}
/** Plan scale and paper overrides from a package's options (#160), and the day the sheet shows. */
export interface SheetOptions { scale?: number; paper?: PaperSize; date?: string }
export function stagePlanPdf(scene: Scene, sheet: SheetOptions = {}) {
  return drawingPdf({
    title: `${scene.title} — ground plan`,
    subtitle: "Ground plan with centre line (CL) and setting line (SL)",
    scale: sheet.scale ?? 50,
    ...(sheet.paper ? { paper: sheet.paper } : {}),
    date: sheet.date,
    units: displayUnitsFor(scene),
    shapes: stagePlanShapes(scene),
    mark: provenanceMark(drawn(scene)),
  });
}
/** Centre-line section: everything the CL cuts, with heights. */
export function stageSectionShapes(scene: Scene): Shape[] {
  const d = Math.max(scene.bounds.depth / 2, ...scene.objects.map((o) => Math.abs(o.position.z) + Math.max(o.size.depth, o.size.width)));
  const cl = centreLine(scene);
  const cut = sectionCut(scene.objects, { x: cl, z: -d }, { x: cl, z: d });
  const shapes: Shape[] = [
    { type: "poly", points: [{ x: 0, y: 0 }, { x: cut.length, y: 0 }], width: 1 },
  ];
  for (const p of cut.pieces) {
    const o = scene.objects.find((x) => x.id === p.id)!;
    shapes.push(
      {
        type: "poly",
        points: [{ x: p.s0, y: p.y0 }, { x: p.s1, y: p.y0 }, { x: p.s1, y: p.y1 }, { x: p.s0, y: p.y1 }],
        closed: true,
        dash: o.provenance === "visual only" ? [1.5, 1] : undefined,
        colour: GREY,
      },
      { type: "text", at: { x: p.s0, y: p.y1 + 0.1 }, text: `${p.name} ${p.y1 >= 0 ? "+" : ""}${formatLengthIn(p.y1, displayUnitsFor(scene), 2)}`, size: 6 },
    );
  }
  for (const level of cut.levels)
    shapes.push({ type: "text", at: { x: cut.length + 0.3, y: level }, text: `${level >= 0 ? "+" : ""}${formatLengthIn(level, displayUnitsFor(scene), 2)}`, size: 6 });
  return shapes;
}
export function stageSectionPdf(scene: Scene, sheet: SheetOptions = {}) {
  const cl = centreLine(scene);
  const cut = sectionCut(scene.objects, { x: cl, z: -1e4 }, { x: cl, z: 1e4 });
  const cutObjects = scene.objects.filter((o) => cut.pieces.some((p) => p.id === o.id));
  return drawingPdf({
    title: `${scene.title} — centre-line section`,
    subtitle: "Section on CL, looking stage left; upstage at left",
    scale: sheet.scale ?? 50,
    ...(sheet.paper ? { paper: sheet.paper } : {}),
    date: sheet.date,
    units: displayUnitsFor(scene),
    shapes: stageSectionShapes(scene),
    mark: provenanceMark(cutObjects),
  });
}

// --- Interiors: plan and section at 1:50 (#18) ------------------------------

type Cut = [{ x: number; z: number }, { x: number; z: number }];
/**
 * Dimensioned interior plan: walls, openings with door swings, room names
 * and areas, and one dimension string per wall. With a section cut, the
 * section A–A' is drawn below the plan at the same scale, with its levels.
 */
export function archPlanShapes(scene: Scene, cut?: Cut | null): Shape[] {
  const units = displayUnitsFor(scene);
  const walls = planWalls(scene.objects),
    openings = planOpenings(scene.objects),
    rooms = planRooms(scene.objects);
  const special = new Set([...walls, ...openings, ...rooms].map((x) => x.id));
  const shapes: Shape[] = [];
  for (const r of rooms)
    shapes.push(
      { type: "poly", points: r.outline.map(toPlan), closed: true, colour: [0.6, 0.6, 0.6], width: 0.3, dash: [2, 1] },
      { type: "text", at: toPlan(r.centre), text: r.name, size: 8 },
      { type: "text", at: { x: r.centre.x, y: -r.centre.z - 0.35 }, text: formatArea(r.area, units), size: 6 },
    );
  shapes.push(...objectShapes(scene.objects.filter((o) => !special.has(o.id))));
  for (const w of walls) {
    const o = scene.objects.find((x) => x.id === w.id)!;
    shapes.push({ type: "poly", points: w.outline.map(toPlan), closed: true, width: 1, fill: [0, 0, 0], dash: o.provenance === "visual only" ? [1.5, 1] : undefined });
  }
  for (const o of openings) {
    shapes.push({ type: "poly", points: o.outline.map(toPlan), closed: true, width: 0.4, colour: GREY });
    if (o.swing) shapes.push({ type: "poly", points: [o.swing.hinge, ...o.swing.arc, o.swing.hinge].map(toPlan), width: 0.3, dash: [1, 0.6] });
  }
  for (const d of dimensionStrings(scene.objects)) {
    const len = Math.hypot(d.to.x - d.from.x, d.to.z - d.from.z) || 1;
    const nx = -(d.to.z - d.from.z) / len,
      nz = (d.to.x - d.from.x) / len,
      off = d.thickness / 2 + 0.4;
    const a = toPlan({ x: d.from.x + nx * off, z: d.from.z + nz * off }),
      b = toPlan({ x: d.to.x + nx * off, z: d.to.z + nz * off });
    shapes.push(
      { type: "poly", points: [a, b], width: 0.3, colour: GREY },
      { type: "text", at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + 0.1 }, text: formatLengthIn(d.length, units), size: 6, colour: GREY },
    );
  }
  if (cut && Math.hypot(cut[1].x - cut[0].x, cut[1].z - cut[0].z) > 1e-6) {
    shapes.push(
      { type: "poly", points: cut.map(toPlan), width: 0.6, dash: [4, 1, 1, 1], colour: ACCENT },
      { type: "text", at: toPlan(cut[0]), text: "A", size: 9, colour: ACCENT },
      { type: "text", at: toPlan(cut[1]), text: "A'", size: 9, colour: ACCENT },
    );
    const section = sectionCut(scene.objects, cut[0], cut[1]);
    const plan = extent(shapes);
    const top = Math.max(3, ...section.pieces.map((p) => p.y1), ...section.ceilings.map((c) => c.top));
    // Below the plan, with a two-metre gap and room for the heading.
    const at = (s: number, y: number) => ({ x: plan.minX + s, y: plan.minY - 2.5 - top + y });
    shapes.push(
      { type: "text", at: at(0, top + 0.8), text: `Section A-A' · ${formatLengthIn(section.length, units)}`, size: 9 },
      { type: "poly", points: [at(0, 0), at(section.length, 0)], width: 1 },
    );
    for (const p of section.pieces)
      shapes.push({ type: "poly", points: [at(p.s0, p.y0), at(p.s1, p.y0), at(p.s1, p.y1), at(p.s0, p.y1)], closed: true, colour: GREY });
    for (const l of section.levels)
      shapes.push({ type: "text", at: at(section.length + 0.3, l), text: `${l >= 0 ? "+" : ""}${formatLengthIn(l, units, 2)}`, size: 6 });
    for (const c of section.ceilings)
      shapes.push({ type: "text", at: at(0.1, c.top - 0.3), text: `${c.name}: ceiling ${formatLengthIn(c.height, units, 2)}`, size: 6 });
  }
  return shapes;
}
/** With `source` (a package's take and revision, #140) the subtitle also states the units and that source. */
export function archPlanPdf(scene: Scene, cut?: Cut | null, source?: string, date?: string) {
  const section = cut ? sectionCut(scene.objects, cut[0], cut[1]) : null;
  const basis = section ? "Dimensioned plan with section A-A' below; geometric drawing from the scene, not a survey" : "Dimensioned plan; geometric drawing from the scene, not a survey";
  return drawingPdf({
    title: `${scene.title} — ${section ? "plan and section" : "plan"}`,
    subtitle: source ? `${basis} · Units: ${displayUnitsFor(scene) === "imperial" ? "feet and inches" : "metres"} · Source: ${source}` : basis,
    scale: 50,
    units: displayUnitsFor(scene),
    shapes: archPlanShapes(scene, cut),
    date,
    mark: provenanceMark(drawn(scene)),
  });
}
