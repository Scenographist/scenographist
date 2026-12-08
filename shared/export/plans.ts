// Plan, section and table serialisers for the lens exports (#15, #16). Pure:
// handoff-packages (#20) calls the same functions from the queue consumer.
import { displayUnitsFor, formatLengthIn } from "../units";
import type { Scene, SceneObject } from "../scene";
import { footprint } from "../lens/geometry";
import { cameraOptics, frustumCorners } from "../lens/film/optics";
import { filmSettings, type CameraParams } from "../lens/film/schema";
import type { FixtureParams, LightingPositionParams } from "../lens/stage/schema";
import { sectionCut } from "../lens/arch/plan";
import { drawingPdf, provenanceMark, tablePdf, type Shape } from "./drawing";

const GREY: [number, number, number] = [0.25, 0.25, 0.25];
const ACCENT: [number, number, number] = [0.1, 0.55, 0.4];
const toPlan = (p: { x: number; z: number }) => ({ x: p.x, y: -p.z });
/** Every visible object as its plan footprint; generated objects dashed. */
export function objectShapes(objects: SceneObject[]): Shape[] {
  return objects
    .filter((o) => o.visible && o.kind !== "camera")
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
    const reach = Math.max(2, Math.min(p.focusDistance, 30));
    const corners = frustumCorners(cam, p, reach);
    // Plan frustum: the horizontal edges at camera height.
    const left = { x: (corners[0].x + corners[3].x) / 2, z: (corners[0].z + corners[3].z) / 2 },
      right = { x: (corners[1].x + corners[2].x) / 2, z: (corners[1].z + corners[2].z) / 2 };
    const colour = cam.id === selectedCamera ? ACCENT : GREY;
    shapes.push(
      { type: "poly", points: [toPlan(cam.position), toPlan(left), toPlan(right)], closed: true, colour, width: 0.5 },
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
export function filmPlanPdf(scene: Scene, selectedCamera?: string, scale = 100) {
  return drawingPdf({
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
export function shotListPdf(scene: Scene, thumbnails?: (Uint8Array | null)[]) {
  return tablePdf({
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
export function stagePlanPdf(scene: Scene) {
  return drawingPdf({
    title: `${scene.title} — ground plan`,
    subtitle: "Ground plan with centre line (CL) and setting line (SL)",
    scale: 50,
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
export function stageSectionPdf(scene: Scene) {
  const cl = centreLine(scene);
  const cut = sectionCut(scene.objects, { x: cl, z: -1e4 }, { x: cl, z: 1e4 });
  const cutObjects = scene.objects.filter((o) => cut.pieces.some((p) => p.id === o.id));
  return drawingPdf({
    title: `${scene.title} — centre-line section`,
    subtitle: "Section on CL, looking stage left; upstage at left",
    scale: 50,
    units: displayUnitsFor(scene),
    shapes: stageSectionShapes(scene),
    mark: provenanceMark(cutObjects),
  });
}
