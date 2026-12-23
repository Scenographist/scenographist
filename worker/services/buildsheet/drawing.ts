/**
 * Workshop drawing as PDF (#24), written with the product's single PDF writer,
 * pdf-lib, through shared/export/drawing.ts. Page 1: front, side, plan and
 * isometric views at the stated scale (1:20, or the next standard scale that
 * fits A3). Page 2: the exploded view (#33), an isometric assembly pulled
 * apart plus every cut-list part laid flat at scale with numbered balloons, at
 * the sheet's scale or the next standard scale that fits A3. Then the cut list with numbered parts, totals and weight. Every
 * page's title block states the scene, piece, date drawn, scale, take name and
 * whether the geometry is exact or visual only. Unchecked dimensions carry " *".
 */
import { PDFDocument } from "pdf-lib";
import { drawingPdf as writeDrawing, layout, tablePdf, type Mark } from "../../../shared/export/drawing";
import type { ReadySheet } from "./sheet";
import { formatWorkshopLength, formatArea } from "../../../shared/units";
import { explodedShapes, viewShapes } from "./views";
import { STANDARD_SCALES } from "./drawing-scale";

export function dimensionLabels(sheet: ReadySheet): Record<string, string> {
  return Object.fromEntries(sheet.dimensions.map((d) => [d.key, `${formatWorkshopLength(d.valueM, sheet.displayUnits)}${d.checked ? "" : " *"}`]));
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
    units: sheet.displayUnits,
    shapes: viewShapes({ ...sheet, labels: dimensionLabels(sheet) }, scale),
  });
  const explodedScale =
    STANDARD_SCALES.filter((s) => s >= scale).find((s) => ["A4", "A3"].includes(layout(explodedShapes(sheet, s), s).sheet.name)) ??
    STANDARD_SCALES[STANDARD_SCALES.length - 1];
  const exploded = await writeDrawing({
    title: `Exploded view: ${sheet.piece.name}`,
    subtitle: `${subtitle}   Scale 1:${explodedScale}`,
    scale: explodedScale,
    mark,
    units: sheet.displayUnits,
    shapes: explodedShapes(sheet, explodedScale),
  });
  const cutList = await tablePdf({
    title: `Cut list: ${sheet.piece.name}`,
    subtitle: `${subtitle}   Scale ${sheet.scale}   Total ${formatArea(sheet.totals.sheetAreaM2, sheet.displayUnits)} (${sheet.totals.sheets} x ${sheet.totals.sheetDimensionsM ? [sheet.totals.sheetDimensionsM.length,sheet.totals.sheetDimensionsM.width].map(v=>formatWorkshopLength(v,sheet.displayUnits)).join(" x ") : sheet.totals.sheetSize}), ${sheet.totals.weightKg} kg`,
    columns: ["No", "Name", "Qty", "Length", "Width", "Thickness", "Material", "Notes"],
    rows: sheet.parts.map((p) => [
      String(p.partNo),
      p.name,
      String(p.quantity),
      formatWorkshopLength(p.lengthM, sheet.displayUnits),
      formatWorkshopLength(p.widthM, sheet.displayUnits),
      formatWorkshopLength(p.thicknessM, sheet.displayUnits),
      p.material,
      p.notes,
    ]),
    mark,
  });
  const doc = await PDFDocument.load(drawing);
  doc.setSubject(`${doc.getSubject()}; dimensions ${sheet.displayUnits === "imperial" ? "feet & inches" : "mm"}`);
  for (const bytes of [exploded, cutList]) {
    const src = await PDFDocument.load(bytes);
    for (const page of await doc.copyPages(src, src.getPageIndices())) doc.addPage(page);
  }
  doc.setKeywords([
    `provenance:${mark}`,
    `scale:${sheet.scale}`,
    `exploded-scale:1:${explodedScale}`,
    `take:${sheet.takeName ?? ""}`,
    `unchecked:${sheet.uncheckedCount}`,
    ...sheet.dimensions.filter((d) => !d.checked).map((d) => `unchecked-dimension:${d.key}`),
  ]);
  return doc.save();
}
