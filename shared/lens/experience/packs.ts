/**
 * Experience/Exhibition handoff packs (#140, owner decision on #47), written
 * from the saved #133 preset of a frozen package snapshot:
 *
 * - stand drawing PDF: dimensioned plan and front elevation of the stand
 *   footprint, set out against the plan's venue grid;
 * - graphics schedule CSV: one row per graphic surface;
 * - visitor route sheet CSV: one row per ordered stop, in saved order.
 *
 * The power/AV schedule is in power-av.ts.
 * Everything is in metres in the scene's centred X/Z frame, Y up. These are
 * planning documents, not fabrication, structural, fire or access approvals.
 */
import { csvGuard } from "../../csv-guard";
import type { Scene, SceneObject } from "../../scene";
import { effectiveMaterialKey, materialName } from "../../scene";
import { displayUnitsFor, formatLengthIn, type DisplayUnits } from "../../units";
import { footprint } from "../geometry";
import { drawingPdf, provenanceMark, type PaperSize, type Shape } from "../../export/drawing";
import { objectShapes } from "../../export/plans";
import { analyzeExperience, EXPERIENCE_LIMITS } from "./analysis";
import { experienceOf, type SavedExperiencePlan } from "./saved";

/** Where the frozen package came from, stated on every pack (#140 acceptance). */
export interface PackSource {
  revision: number;
  take: { number: number | null; name: string | null } | null;
}
export const sourceText = (s: PackSource) =>
  s.take
    ? s.take.number === null
      ? `deleted take, scene revision ${s.revision}`
      : `take ${s.take.number}${s.take.name ? ` "${s.take.name}"` : ""}, scene revision ${s.revision}`
    : `live scene, revision ${s.revision}`;

// ---- CSV ----
// Free text is guarded against spreadsheet formula execution with a leading
// apostrophe. An ID is an opaque saved key, written exactly unless it could
// itself start a formula: the scene accepts any text as an ID.
// Numbers keep six decimals; a nonzero value below that is never written as 0.
const quote = (v: string) => `"${v.replace(/"/g, '""')}"`;
export type Cell = { id: string } | string | number | null;
const cell = (v: Cell) =>
  v === null ? '""' : typeof v === "number" ? (v !== 0 && Math.abs(v) < 1e-6 ? String(v) : String(Number(v.toFixed(6)))) : typeof v === "string" ? quote(csvGuard(v)) : quote(csvGuard(v.id));
export const csv = (header: string[], rows: Cell[][]) =>
  [header.map((h) => quote(h)).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\r\n") + "\r\n";
export const id = (v: string) => ({ id: v });

// ---- Venue grid ----
/** Grid lines are indexed from the saved origin: C0/R0 pass through it, C1 is one spacing east (+X), R1 one spacing south (+Z). */
export function gridSetOut(plan: Pick<SavedExperiencePlan, "grid">, p: { x: number; z: number }) {
  const { origin, spacing } = plan.grid;
  const c = Math.round((p.x - origin.x) / spacing),
    r = Math.round((p.z - origin.z) / spacing);
  return { ref: `C${c}/R${r}`, dx: p.x - (origin.x + c * spacing), dz: p.z - (origin.z + r * spacing) };
}

// ---- Stand drawing ----
const GREY: [number, number, number] = [0.6, 0.6, 0.6];
const ACCENT: [number, number, number] = [0.1, 0.55, 0.4];
const toPlan = (p: { x: number; z: number }) => ({ x: p.x, y: -p.z });

/** The stand: objects the plan references (zones, equipment, points); else every drawn object. */
export function standObjects(scene: Scene, plan: SavedExperiencePlan): SceneObject[] {
  const drawn = scene.objects.filter((o) => o.visible && o.kind !== "camera" && o.kind !== "world" && o.kind !== "part" && o.kind !== "cable");
  const referenced = new Set([
    ...plan.zones.flatMap((z) => z.objectIds),
    ...plan.equipment.map((e) => e.objectId),
    ...plan.pointsOfInterest.flatMap((p) => (p.objectId ? [p.objectId] : [])),
  ]);
  const stand = drawn.filter((o) => referenced.has(o.id));
  return stand.length ? stand : drawn;
}
function bbox(points: { x: number; z: number }[]) {
  return {
    minX: Math.min(...points.map((p) => p.x)), maxX: Math.max(...points.map((p) => p.x)),
    minZ: Math.min(...points.map((p) => p.z)), maxZ: Math.max(...points.map((p) => p.z)),
  };
}
/** A dimension line from a to b (drawing coordinates) with end ticks and its value. */
function dimension(a: { x: number; y: number }, b: { x: number; y: number }, value: string, labelOffset: { x: number; y: number }): Shape[] {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, t = 0.15;
  const nx = (-dy / len) * t, ny = (dx / len) * t;
  return [
    { type: "poly", points: [a, b], width: 0.4 },
    { type: "poly", points: [{ x: a.x - nx, y: a.y - ny }, { x: a.x + nx, y: a.y + ny }], width: 0.4 },
    { type: "poly", points: [{ x: b.x - nx, y: b.y - ny }, { x: b.x + nx, y: b.y + ny }], width: 0.4 },
    { type: "text", at: { x: (a.x + b.x) / 2 + labelOffset.x, y: (a.y + b.y) / 2 + labelOffset.y }, text: value, size: 7 },
  ];
}

export interface StandDrawing {
  shapes: Shape[];
  footprint: { widthM: number; depthM: number; heightM: number; minX: number; minZ: number };
  setOut: ReturnType<typeof gridSetOut>;
  units: DisplayUnits;
}
/** Plan (top) and front elevation looking north (below), both at the sheet scale. */
export function standDrawingShapes(scene: Scene, plan: SavedExperiencePlan): StandDrawing {
  const units = displayUnitsFor(scene), len = (m: number) => formatLengthIn(m, units, 2);
  const stand = standObjects(scene, plan);
  const venue = bbox(plan.venue);
  const pts = stand.length ? stand.flatMap((o) => footprint(o).map((p) => ({ x: p.x, z: p.z }))) : plan.venue;
  const f = bbox(pts);
  const shapes: Shape[] = [{ type: "poly", points: plan.venue.map(toPlan), closed: true, width: 1 }];
  // Venue grid within the venue's extent.
  const { origin, spacing } = plan.grid;
  for (let c = Math.ceil((venue.minX - origin.x) / spacing); origin.x + c * spacing <= venue.maxX + 1e-9; c++) {
    const x = origin.x + c * spacing;
    shapes.push(
      { type: "poly", points: [{ x, y: -venue.minZ }, { x, y: -venue.maxZ }], dash: [2, 1], colour: GREY, width: 0.3 },
      { type: "text", at: { x: x - 0.1, y: -venue.minZ + 0.25 }, text: `C${c}`, size: 6, colour: GREY },
    );
  }
  for (let r = Math.ceil((venue.minZ - origin.z) / spacing); origin.z + r * spacing <= venue.maxZ + 1e-9; r++) {
    const z = origin.z + r * spacing;
    shapes.push(
      { type: "poly", points: [{ x: venue.minX, y: -z }, { x: venue.maxX, y: -z }], dash: [2, 1], colour: GREY, width: 0.3 },
      { type: "text", at: { x: venue.minX - 0.7, y: -z - 0.05 }, text: `R${r}`, size: 6, colour: GREY },
    );
  }
  for (const z of plan.zones) {
    const c = bbox(z.outline);
    shapes.push(
      { type: "poly", points: z.outline.map(toPlan), closed: true, colour: ACCENT, width: 0.5 },
      { type: "text", at: { x: c.minX + 0.1, y: -c.minZ - 0.3 }, text: `${z.name} [${z.id}]`, size: 6, colour: ACCENT },
    );
  }
  shapes.push(...objectShapes(stand));
  // Stand footprint and its overall dimensions.
  shapes.push({ type: "poly", points: [{ x: f.minX, z: f.minZ }, { x: f.maxX, z: f.minZ }, { x: f.maxX, z: f.maxZ }, { x: f.minX, z: f.maxZ }].map(toPlan), closed: true, dash: [4, 1, 1, 1], width: 0.5 });
  const below = Math.max(f.maxZ, venue.maxZ) + 0.8, right = Math.max(f.maxX, venue.maxX) + 0.8;
  shapes.push(
    ...dimension({ x: f.minX, y: -below }, { x: f.maxX, y: -below }, `Stand width ${len(f.maxX - f.minX)}`, { x: -0.8, y: -0.35 }),
    ...dimension({ x: right, y: -f.minZ }, { x: right, y: -f.maxZ }, `Stand depth ${len(f.maxZ - f.minZ)}`, { x: 0.2, y: 0 }),
  );
  // Set-out of the stand's north-west corner from the nearest grid intersection.
  const setOut = gridSetOut(plan, { x: f.minX, z: f.minZ });
  const node = { x: f.minX - setOut.dx, z: f.minZ - setOut.dz };
  if (Math.abs(setOut.dx) > 1e-9) shapes.push(...dimension(toPlan({ x: node.x, z: f.minZ - 0.4 }), toPlan({ x: f.minX, z: f.minZ - 0.4 }), len(Math.abs(setOut.dx)), { x: -0.2, y: 0.15 }));
  if (Math.abs(setOut.dz) > 1e-9) shapes.push(...dimension(toPlan({ x: f.minX - 0.4, z: node.z }), toPlan({ x: f.minX - 0.4, z: f.minZ }), len(Math.abs(setOut.dz)), { x: -1.2, y: 0 }));
  shapes.push({ type: "text", at: { x: venue.minX, y: -below - 0.9 }, text: `Set-out: stand corner (x ${len(f.minX)}, z ${len(f.minZ)}) is ${len(Math.abs(setOut.dx))} ${setOut.dx < 0 ? "west" : "east"} and ${len(Math.abs(setOut.dz))} ${setOut.dz < 0 ? "north" : "south"} of grid ${setOut.ref}; grid spacing ${len(spacing)}.`, size: 7 });

  // Front elevation, looking north: X across, height up; footprints from yaw, no pitch or roll.
  const heights = stand.map((o) => o.position.y + o.size.height / 2);
  const top = Math.max(0, ...heights), base = Math.min(0, ...stand.map((o) => o.position.y - o.size.height / 2));
  const y0 = -below - 2.5 - top; // ground line of the elevation, below the plan
  shapes.push(
    { type: "text", at: { x: venue.minX, y: y0 + top + 0.6 }, text: "Front elevation (looking north)", size: 8 },
    { type: "poly", points: [{ x: venue.minX, y: y0 }, { x: venue.maxX, y: y0 }], width: 1 },
  );
  for (const o of stand) {
    const xs = footprint(o).map((p) => p.x), lo = Math.min(...xs), hi = Math.max(...xs);
    const b = y0 + o.position.y - o.size.height / 2, t = y0 + o.position.y + o.size.height / 2;
    shapes.push(
      { type: "poly", points: [{ x: lo, y: b }, { x: hi, y: b }, { x: hi, y: t }, { x: lo, y: t }], closed: true, dash: o.provenance === "visual only" ? [1.5, 1] : undefined, colour: [0.25, 0.25, 0.25] },
      { type: "text", at: { x: lo, y: t + 0.08 }, text: o.name, size: 5 },
    );
  }
  shapes.push(...dimension({ x: f.maxX + 0.6, y: y0 + base }, { x: f.maxX + 0.6, y: y0 + top }, `Height ${len(top - base)}`, { x: 0.2, y: 0 }));
  return {
    shapes,
    footprint: { widthM: f.maxX - f.minX, depthM: f.maxZ - f.minZ, heightM: top - base, minX: f.minX, minZ: f.minZ },
    setOut,
    units,
  };
}
export function standDrawingPdf(scene: Scene, source: PackSource, sheet: { scale?: number; paper?: PaperSize; date?: string } = {}) {
  const plan = experienceOf(scene);
  if (!plan) throw new Error("No saved experience preset");
  const d = standDrawingShapes(scene, plan);
  const unitsLabel = d.units === "imperial" ? "feet and inches" : "metres";
  return drawingPdf({
    title: `${scene.title} — stand plan and elevation`,
    subtitle: `Units: ${unitsLabel} · Source: ${sourceText(source)} · Venue grid C/R from the saved origin`,
    scale: sheet.scale ?? 50,
    ...(sheet.paper ? { paper: sheet.paper } : {}),
    date: sheet.date,
    units: d.units,
    shapes: d.shapes,
    mark: provenanceMark(standObjects(scene, plan)),
  });
}

// ---- Graphics schedule ----
export const GRAPHICS_HEADER = [
  "Surface ID", "Object ID", "Surface", "Zone ID", "Zone", "Width (m)", "Height (m)", "Depth (m)",
  "Material key", "Material", "X (m)", "Y (m)", "Z (m)", "Yaw (deg)", "Grid", "Grid offset X (m)", "Grid offset Z (m)", "Provenance", "Notes", "Source",
  // Appended (owner decision, #140): bottom of the box = Y (m) - Height (m)/2. Kept last so earlier columns keep their positions.
  "Bottom (m)",
];
/** One row per graphics equipment entry, in saved order. Sizes are the object's bounding dimensions, not print bleed. */
export function graphicsScheduleCsv(scene: Scene, source: PackSource) {
  const plan = experienceOf(scene);
  if (!plan) throw new Error("No saved experience preset");
  const objects = new Map(scene.objects.map((o) => [o.id, o]));
  const zones = new Map(plan.zones.map((z) => [z.id, z]));
  const rows = plan.equipment
    .filter((e) => e.kind === "graphics")
    .map((e): Cell[] => {
      const o = objects.get(e.objectId);
      if (!o) throw new Error(`Missing scene object: ${e.objectId}`);
      const key = effectiveMaterialKey(scene, o), set = gridSetOut(plan, o.position);
      return [
        id(e.id), id(o.id), o.name, e.zoneId ? id(e.zoneId) : null, e.zoneId ? zones.get(e.zoneId)!.name : null,
        o.size.width, o.size.height, o.size.depth, key, key === null ? null : materialName(scene, key),
        o.position.x, o.position.y, o.position.z, o.rotation.y, set.ref, set.dx, set.dz, o.provenance, e.notes || null, sourceText(source), o.position.y - o.size.height / 2,
      ];
    });
  return csv(GRAPHICS_HEADER, rows);
}

// ---- Visitor route sheet ----
export const ROUTE_HEADER = [
  "Route ID", "Route", "Stop", "Stop ID", "Zone ID", "Zone", "Zone kind", "Revisit",
  "Dwell intent (s)", "Dwell basis", "Zone area (m2)", "Zone geometry",
  "Route length (m)", "Target width (m)", "Centreline clearance (m)", "Centred corridor width (m)", "Clearance below target", "Source",
];
/**
 * One row per stop, numbered in the saved order of each route's stopIds and
 * zoneIds. Dwell intent is the owner's assumed sequence duration for the zone
 * where one is saved, otherwise blank ("unknown", never zero). Clearance is
 * plan-box geometry from analyzeExperience, not a crowd or egress assessment.
 */
export function visitorRouteCsv(scene: Scene, source: PackSource) {
  const plan = experienceOf(scene);
  if (!plan) throw new Error("No saved experience preset");
  const a = analyzeExperience(plan, scene);
  const zones = new Map(a.zones.map((z) => [z.id, z]));
  const routes = new Map(a.routes.map((r) => [r.id, r]));
  const dwell = new Map<string, number | null>();
  for (const s of plan.sequence) if (!dwell.has(s.zoneId)) dwell.set(s.zoneId, s.assumedDurationSeconds);
  const rows: Cell[][] = [];
  for (const route of plan.routes) {
    const r = routes.get(route.id)!, seen = new Set<string>();
    route.stopIds.forEach((stopId, i) => {
      const zoneId = route.zoneIds[i], z = zones.get(zoneId)!;
      const d = dwell.get(zoneId) ?? null;
      rows.push([
        id(route.id), route.name, i + 1, id(stopId), id(zoneId), z.name, z.kind, seen.has(zoneId) ? "yes" : "no",
        d, d === null ? "unknown" : "owner assumption", z.areaM2, z.visualOnly ? "visual only" : "plan polygon",
        r.lengthM, r.targetWidthM, r.clearanceM, r.centredCorridorWidthM, r.underTarget === null ? "unknown" : r.underTarget ? "yes" : "no", sourceText(source),
      ]);
      seen.add(zoneId);
    });
  }
  return csv(ROUTE_HEADER, rows);
}
export const EXPERIENCE_PACK_NOTICE = EXPERIENCE_LIMITS;
