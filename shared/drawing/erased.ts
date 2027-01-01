/**
 * Takes what the eraser removed out of a drawing's strokes (#1231), so a saved
 * file doesn't hold what its picture no longer shows. The picture stays the
 * same: a stroke is cut only where all of its width is certainly erased, and
 * an eraser stroke only where it touches no ink that is left. Ink under other
 * ink isn't erased and stays.
 */
import type { DrawAction } from "./document";

type Point = { x: number; y: number };
/** Half the diagonal of a pixel and a little more: a pixel this far inside an edge is wholly on that side of it. */
const EDGE = 0.75;

/** The line that an action is painted along, as the page paints it. */
function lineOf({ type, points, endPoint: end }: DrawAction): Point[] {
  const [a] = points;
  if (type === "path") return points;
  if (!end) return [];
  if (type === "line") return [a, end];
  if (type === "rectangle") return [a, { x: end.x, y: a.y }, end, { x: a.x, y: end.y }, a];
  const r = Math.hypot(end.x - a.x, end.y - a.y), n = Math.max(16, Math.ceil(Math.PI * r));
  return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + r * Math.cos(2 * Math.PI * i / n), y: a.y + r * Math.sin(2 * Math.PI * i / n) }));
}

/** Marks each pixel of the sheet whose middle is within `reach` of the line. */
function mark(mask: Uint8Array, width: number, height: number, line: readonly Point[], reach: number) {
  if (reach <= 0) return;
  for (let i = 0; i < line.length; i++) {
    const a = line[i], b = line[i + 1] ?? (i ? null : a);
    if (!b) return;
    const dx = b.x - a.x, dy = b.y - a.y, long = dx * dx + dy * dy;
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - reach)), x1 = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x) + reach));
    const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - reach)), y1 = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y) + reach));
    const reachSquared = reach * reach;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      // A mask is monotonic: repeated coverage cannot change a pixel already marked.
      const index = y * width + x;
      if (mask[index]) continue;
      const px = x + 0.5 - a.x, py = y + 0.5 - a.y, t = long ? Math.max(0, Math.min(1, (px * dx + py * dy) / long)) : 0;
      if ((px - t * dx) ** 2 + (py - t * dy) ** 2 <= reachSquared) mask[index] = 1;
    }
  }
}

/** Whether every (or any) pixel of the sheet within `reach` of a point is marked. */
function around(mask: Uint8Array, width: number, height: number, { x: cx, y: cy }: Point, reach: number, want: "every" | "any"): boolean {
  const x0 = Math.max(0, Math.floor(cx - reach)), x1 = Math.min(width - 1, Math.ceil(cx + reach)), y1 = Math.min(height - 1, Math.ceil(cy + reach));
  for (let y = Math.max(0, Math.floor(cy - reach)); y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > reach * reach) continue;
    if (!!mask[y * width + x] === (want === "any")) return want === "any";
  }
  return want === "every";
}

/** The parts of a line where `stays`, looked at once a pixel. Null when that is all of it. */
function parts(line: readonly Point[], stays: (p: Point) => boolean): Point[][] | null {
  const out: Point[][] = [];
  let open: Point[] | null = null, last: Point | null = null, whole = true;
  const see = (p: Point, corner: boolean) => {
    if (stays(p)) {
      if (!open) out.push(open = [p]);
      else if (corner) open.push(p);
      last = p;
    } else {
      whole = false;
      if (open && last && open[open.length - 1] !== last) open.push(last);
      open = null;
    }
  };
  line.forEach((b, i) => {
    const a = line[i - 1];
    if (a) {
      const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y));
      for (let k = 1; k < n; k++) see({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n }, false);
    }
    see(b, true);
  });
  return whole ? null : out;
}

export function withoutErased(actions: readonly DrawAction[], { width, height }: { width: number; height: number }): DrawAction[] {
  if (!actions.some((a) => a.erase)) return [...actions];
  const sheet = () => new Uint8Array(width * height);
  // A piece is a plain path. It has no `endPoint`: on a path that repeats where the whole stroke began.
  const cut = (action: DrawAction, stays: (p: Point) => boolean): DrawAction[] => {
    const { endPoint: _, ...rest } = action, pieces = parts(lineOf(action), stays);
    return pieces ? pieces.map((points) => ({ ...rest, type: "path", points })) : [action];
  };
  // Last to first: what was erased after each stroke.
  const erased = sheet(), left: DrawAction[][] = [];
  for (const action of [...actions].reverse()) {
    const half = action.strokeWidth / 2;
    if (action.erase) {
      mark(erased, width, height, lineOf(action), half - EDGE);
      left.push([action]);
    } else {
      const reach = half + EDGE, gone = (p: Point) => around(erased, width, height, p, reach, "any") && around(erased, width, height, p, reach, "every");
      const onSheet = (p: Point) => p.x > -reach && p.y > -reach && p.x < width + reach && p.y < height + reach;
      // Only a stroke that lost something is cut, and then the part of a circle beyond the sheet goes too.
      left.push(parts(lineOf(action), (p) => !gone(p)) ? cut(action, (p) => onSheet(p) && !gone(p)) : [action]);
    }
  }
  // First to last: which eraser strokes still have something to erase.
  const ink = sheet();
  let hasInk = false;
  return left.reverse().flat().flatMap((action) => {
    const half = action.strokeWidth / 2;
    if (action.erase) return hasInk ? cut(action, (p) => around(ink, width, height, p, half + EDGE, "any")) : [];
    hasInk = true;
    mark(ink, width, height, lineOf(action), half + EDGE);
    return [action];
  });
}
