// Scaled PDF drawings and tables. The product's single PDF writer is pdf-lib
// (#15 Infrastructure): pure JavaScript, no DOM or Node file APIs, proven in
// the Workers pool by worker/test/lens-exports.test.ts. #16, #24 and #20
// reuse this module and add no other PDF library.
import type { PDFFont, PDFPage } from "pdf-lib";
import { METRES_PER_FOOT, type DisplayUnits } from "../units";
import type { SceneObject } from "../scene";

/**
 * The writer, loaded when a PDF is made. Studio imports this file for its shapes
 * and marks, and a static import would add the writer to every first load (#157).
 */
let rgb: typeof import("pdf-lib").rgb;
async function pdfWriter() {
  const lib = await import("pdf-lib");
  rgb = lib.rgb;
  return lib;
}

export const MM = 72 / 25.4; // PDF points per millimetre
export type Mark = "exact" | "visual only";
/** Exact only if every object drawn is exact. */
export function provenanceMark(objects: Pick<SceneObject, "provenance">[]): Mark {
  return objects.every((o) => o.provenance === "exact") ? "exact" : "visual only";
}
export const markText = (mark: Mark) =>
  mark === "exact"
    ? "EXACT — every object drawn is exact geometry"
    : "VISUAL ONLY — includes generated objects, drawn as their measured boxes";

export interface Point {
  x: number;
  y: number;
}
export type Shape =
  | { type: "poly"; points: Point[]; closed?: boolean; dash?: number[]; colour?: [number, number, number]; width?: number; fill?: [number, number, number] }
  | { type: "text"; at: Point; text: string; size?: number; colour?: [number, number, number] };
export interface Drawing {
  title: string;
  subtitle: string;
  /** Scale denominator: 50 means 1:50. Drawing units are metres. */
  scale: number;
  shapes: Shape[];
  mark: Mark;
  units?: DisplayUnits;
  /** Smallest sheet to use (#160); a larger one is used when the drawing does not fit. */
  paper?: PaperSize;
  /** The day printed in the title block, as YYYY-MM-DD. Today when not given. */
  date?: string;
}
export type PaperSize = "A4" | "A3" | "A2" | "A1" | "A0";
const sheets = [
  { name: "A4", w: 297, h: 210 },
  { name: "A3", w: 420, h: 297 },
  { name: "A2", w: 594, h: 420 },
  { name: "A1", w: 841, h: 594 },
  { name: "A0", w: 1189, h: 841 },
];
const MARGIN = 15,
  TITLE = 28,
  // Height kept clear above the title block for the scale bar, so a drawing
  // that fills the sheet cannot run over it.
  BAR = 9;
export function extent(shapes: Shape[]) {
  const pts = shapes.flatMap((s) => (s.type === "poly" ? s.points : [s.at]));
  if (!pts.length) return { minX: 0, maxX: 1, minY: 0, maxY: 1 };
  return {
    minX: Math.min(...pts.map((p) => p.x)),
    maxX: Math.max(...pts.map((p) => p.x)),
    minY: Math.min(...pts.map((p) => p.y)),
    maxY: Math.max(...pts.map((p) => p.y)),
  };
}
/**
 * Page layout in millimetres. Picks the smallest ISO landscape sheet that
 * holds the drawing at scale; beyond A0 the sheet grows to fit (no tiling).
 */
export function layout(shapes: Shape[], scale: number, paper?: PaperSize) {
  const e = extent(shapes);
  const wMm = ((e.maxX - e.minX) * 1000) / scale,
    hMm = ((e.maxY - e.minY) * 1000) / scale;
  const needW = wMm + 2 * MARGIN,
    needH = hMm + 2 * MARGIN + TITLE + BAR;
  const from = paper ? Math.max(0, sheets.findIndex((s) => s.name === paper)) : 0;
  const sheet = sheets.slice(from).find((s) => s.w >= needW && s.h >= needH) ?? {
    name: "custom",
    w: Math.ceil(needW),
    h: Math.ceil(needH),
  };
  const ox = (sheet.w - wMm) / 2,
    oy = MARGIN + TITLE + BAR + (sheet.h - MARGIN - TITLE - BAR - MARGIN - hMm) / 2;
  return {
    sheet,
    /** Drawing metres to page millimetres, origin bottom-left. */
    toPage: (p: Point): Point => ({
      x: ox + ((p.x - e.minX) * 1000) / scale,
      y: oy + ((p.y - e.minY) * 1000) / scale,
    }),
  };
}
function line(page: PDFPage, a: Point, b: Point, width: number, colour = [0, 0, 0] as [number, number, number], dash?: number[]) {
  page.drawLine({
    start: { x: a.x * MM, y: a.y * MM },
    end: { x: b.x * MM, y: b.y * MM },
    thickness: width,
    color: rgb(...colour),
    dashArray: dash?.map((d) => d * MM),
  });
}
// The standard fonts use WinAnsi; replace characters it cannot encode.
const safe = (s: string) =>
  s.replace(/[—–]/g, "-").replace(/[×]/g, "x").replace(/[²]/g, "2").replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
function text(page: PDFPage, font: PDFFont, at: Point, value: string, size = 8, colour: [number, number, number] = [0, 0, 0]) {
  page.drawText(safe(value), { x: at.x * MM, y: at.y * MM, size, font, color: rgb(...colour) });
}
function titleBlock(page: PDFPage, font: PDFFont, bold: PDFFont, sheet: { w: number }, d: { title: string; subtitle: string; mark: Mark; scale?: number; date?: string }) {
  const y = MARGIN;
  line(page, { x: MARGIN, y: y + TITLE - 4 }, { x: sheet.w - MARGIN, y: y + TITLE - 4 }, 0.5);
  text(page, bold, { x: MARGIN, y: y + TITLE - 11 }, d.title, 11);
  text(page, font, { x: MARGIN, y: y + TITLE - 17 }, d.subtitle, 8);
  text(page, bold, { x: MARGIN, y: y + 2 }, markText(d.mark), 8, d.mark === "exact" ? [0, 0, 0] : [0.7, 0.35, 0]);
  if (d.scale) text(page, font, { x: sheet.w - MARGIN - 40, y: y + TITLE - 11 }, `Scale 1:${d.scale}`, 9);
  text(page, font, { x: sheet.w - MARGIN - 40, y: y + TITLE - 17 }, d.date ?? new Date().toISOString().slice(0, 10), 8);
}
/** Five-metre scale bar with one-metre ticks, at the drawing's scale. */
function scaleBar(page: PDFPage, font: PDFFont, scale: number, at: Point, units: DisplayUnits = "metric") {
  const metre = (units === "imperial" ? METRES_PER_FOOT : 1) * 1000 / scale;
  line(page, at, { x: at.x + 5 * metre, y: at.y }, 1);
  for (let i = 0; i <= 5; i++) {
    line(page, { x: at.x + i * metre, y: at.y }, { x: at.x + i * metre, y: at.y + 2 }, 0.5);
    text(page, font, { x: at.x + i * metre - 0.8, y: at.y + 3 }, String(i), 6);
  }
  text(page, font, { x: at.x + 5 * metre + 2, y: at.y - 1 }, units === "imperial" ? "ft" : "m", 7);
}
export async function drawingPdf(d: Drawing): Promise<Uint8Array> {
  // Wall-clock metadata changes compressed bytes between package planning and writing.
  // The visible title block already records the drawing date.
  const { PDFDocument, StandardFonts } = await pdfWriter();
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setTitle(d.title);
  doc.setSubject(markText(d.mark));
  doc.setKeywords([`provenance:${d.mark}`, `scale:1:${d.scale}`]);
  doc.setProducer("Scenographist");
  doc.setCreator("Scenographist");
  const font = await doc.embedFont(StandardFonts.Helvetica),
    bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const { sheet, toPage } = layout(d.shapes, d.scale, d.paper);
  const page = doc.addPage([sheet.w * MM, sheet.h * MM]);
  for (const s of d.shapes) {
    if (s.type === "text") {
      text(page, font, toPage(s.at), s.text, s.size ?? 7, s.colour);
      continue;
    }
    const pts = s.points.map(toPage);
    if (s.fill && pts.length > 2) {
      const path = pts.map((p, i) => `${i ? "L" : "M"} ${p.x * MM} ${-p.y * MM}`).join(" ") + " Z";
      page.drawSvgPath(path, { x: 0, y: 0, color: rgb(...s.fill), opacity: 0.25, borderWidth: 0 });
    }
    for (let i = 1; i < pts.length; i++) line(page, pts[i - 1], pts[i], s.width ?? 0.6, s.colour, s.dash);
    if (s.closed && pts.length > 2) line(page, pts[pts.length - 1], pts[0], s.width ?? 0.6, s.colour, s.dash);
  }
  scaleBar(page, font, d.scale, { x: MARGIN, y: MARGIN + TITLE + 2 }, d.units);
  titleBlock(page, font, bold, sheet, d);
  return doc.save();
}
export interface Table {
  title: string;
  subtitle: string;
  columns: string[];
  rows: string[][];
  mark: Mark;
  /** Optional PNG per row, drawn in the first column. */
  images?: (Uint8Array | null)[];
  /** The day printed in the title block, as YYYY-MM-DD. Today when not given. */
  date?: string;
}
export async function tablePdf(t: Table): Promise<Uint8Array> {
  // Wall-clock metadata changes compressed bytes between package planning and writing.
  // The visible title block already records the drawing date.
  const { PDFDocument, StandardFonts } = await pdfWriter();
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setTitle(t.title);
  doc.setSubject(markText(t.mark));
  doc.setKeywords([`provenance:${t.mark}`]);
  doc.setProducer("Scenographist");
  const font = await doc.embedFont(StandardFonts.Helvetica),
    bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const sheet = { w: 297, h: 210 };
  const rowH = t.images ? 22 : 8,
    colW = (sheet.w - 2 * MARGIN) / t.columns.length;
  let page = doc.addPage([sheet.w * MM, sheet.h * MM]);
  titleBlock(page, font, bold, sheet, t);
  let y = sheet.h - MARGIN - 6;
  const header = () => {
    t.columns.forEach((c, i) => text(page, bold, { x: MARGIN + i * colW, y }, c, 8));
    y -= 3;
    line(page, { x: MARGIN, y }, { x: sheet.w - MARGIN, y }, 0.5);
    y -= rowH - 2;
  };
  header();
  for (let r = 0; r < t.rows.length; r++) {
    if (y < MARGIN + TITLE + 4) {
      page = doc.addPage([sheet.w * MM, sheet.h * MM]);
      titleBlock(page, font, bold, sheet, t);
      y = sheet.h - MARGIN - 6;
      header();
    }
    const png = t.images?.[r];
    if (png) {
      try {
        const image = await doc.embedPng(png);
        const h = rowH - 4,
          w = Math.min(colW - 2, (h * image.width) / image.height);
        page.drawImage(image, { x: MARGIN * MM, y: (y - 1) * MM, width: w * MM, height: h * MM });
      } catch {
        // A thumbnail that is not a PNG is left out; the row still prints.
      }
    }
    t.rows[r].forEach((cell, i) =>
      text(page, font, { x: MARGIN + i * colW, y: y + (t.images ? rowH / 2 - 2 : 0) }, cell.slice(0, Math.floor(colW / 1.6)), 8),
    );
    y -= rowH;
  }
  return doc.save();
}
