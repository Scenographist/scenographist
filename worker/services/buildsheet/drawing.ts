/**
 * Workshop drawing as PDF (#24), written with the product's single PDF writer,
 * pdf-lib, through shared/export/drawing.ts. Page 1: front, side, plan and
 * isometric views at the stated scale (1:20, or the next standard scale that
 * fits A3). Then the cut list with numbered parts, totals and weight. Every
 * page's title block states the scene, piece, date drawn, scale, take name and
 * whether the geometry is exact or visual only. Unchecked dimensions carry " *".
 */
import { PDFDocument } from "pdf-lib";
import { drawingPdf as writeDrawing, tablePdf, type Mark } from "../../../shared/export/drawing";
import type { ReadySheet } from "./sheet";
import { mm as toMm } from "./csv";
import { viewShapes } from "./views";

export function dimensionLabels(sheet: ReadySheet): Record<string, string> {
  return Object.fromEntries(sheet.dimensions.map((d) => [d.key, `${toMm(d.valueM)} mm${d.checked ? "" : " *"}`]));
}

export function titleLines(sheet: ReadySheet) {
  return {
    title: `Build sheet: ${sheet.piece.name}`,
    subtitle: [
      `Scene: ${sheet.scene.title}`,
      `Piece: ${sheet.piece.name}`,
      `Date drawn: ${sheet.piece.dateDrawn}`,
      `Take: ${sheet.takeName ?? ""}`,
      `${sheet.uncheckedCount} unchecked dimension(s) marked *`,
    ].join("   "),
  };
}

export async function drawingPdf(sheet: ReadySheet): Promise<Uint8Array> {
  const scale = Number(sheet.scale.split(":")[1]);
  const mark: Mark = sheet.piece.fidelity === "exact" ? "exact" : "visual only";
  const { title, subtitle } = titleLines(sheet);
  const drawing = await writeDrawing({
    title,
    subtitle,
    scale,
    mark,
    shapes: viewShapes({ ...sheet, labels: dimensionLabels(sheet) }, scale),
  });
  const cutList = await tablePdf({
    title: `Cut list: ${sheet.piece.name}`,
    subtitle: `${subtitle}   Scale ${sheet.scale}   Total ${sheet.totals.sheetAreaM2} m2 (${sheet.totals.sheets} x ${sheet.totals.sheetSize}), ${sheet.totals.weightKg} kg`,
    columns: ["No", "Name", "Qty", "Length mm", "Width mm", "Thick. mm", "Material", "Notes"],
    rows: sheet.parts.map((p) => [
      String(p.partNo),
      p.name,
      String(p.quantity),
      String(toMm(p.lengthM)),
      String(toMm(p.widthM)),
      String(toMm(p.thicknessM)),
      p.material,
      p.notes,
    ]),
    mark,
  });
  const doc = await PDFDocument.load(drawing);
  const table = await PDFDocument.load(cutList);
  for (const page of await doc.copyPages(table, table.getPageIndices())) doc.addPage(page);
  doc.setKeywords([
    `provenance:${mark}`,
    `scale:${sheet.scale}`,
    `take:${sheet.takeName ?? ""}`,
    `unchecked:${sheet.uncheckedCount}`,
    ...sheet.dimensions.filter((d) => !d.checked).map((d) => `unchecked-dimension:${d.key}`),
  ]);
  return doc.save();
}
