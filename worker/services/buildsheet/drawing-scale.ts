/**
 * The drawing scale for a piece: 1:20 when the front, side and plan views fit
 * on an A3 landscape sheet at that scale, else the next standard scale that
 * fits. The title block states the scale actually used.
 */
export const STANDARD_SCALES = [20, 25, 50, 100, 200, 500];

export function drawingScale(o: { width: number; depth: number; height: number }) {
  for (const s of STANDARD_SCALES) {
    const mm = (m: number) => (m * 1000) / s;
    // Layout of drawing.ts on A3 landscape (mm): front view from x 20, top at
    // y 262; plan 22 mm below it; side view 25 mm right of the front view. The
    // title block occupies x 300-410, y 10-72.
    const right = 20 + mm(o.width) + 25 + mm(o.depth);
    const planBottom = 262 - mm(o.height) - 22 - mm(o.depth);
    const sideBottom = 262 - mm(o.height);
    const sideClear = sideBottom >= 80 || right <= 295;
    if (right <= 405 && planBottom >= 15 && sideClear && 20 + mm(o.width) <= 295) return s;
  }
  return STANDARD_SCALES[STANDARD_SCALES.length - 1];
}
