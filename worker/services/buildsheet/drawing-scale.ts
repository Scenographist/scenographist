/**
 * The drawing scale for a piece: 1:20 when the front, side, plan and
 * isometric views fit an A3 landscape sheet at that scale (the shared pdf-lib
 * writer, shared/export/drawing.ts, picks the sheet), else the next standard
 * scale that fits. The title block states the scale actually used.
 */
import { layout } from "../../../shared/export/drawing";
import { viewShapes } from "./views";

export const STANDARD_SCALES = [20, 25, 50, 100, 200, 500];
const FITS = new Set(["A4", "A3"]);

export function drawingScale(o: { width: number; depth: number; height: number }) {
  for (const s of STANDARD_SCALES) {
    const shapes = viewShapes({ overall: o, profile: [], primitives: [] }, s);
    if (FITS.has(layout(shapes, s).sheet.name)) return s;
  }
  return STANDARD_SCALES[STANDARD_SCALES.length - 1];
}
