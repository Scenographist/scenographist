/**
 * Pure Blockout geometry (#7), shared by the Studio footer and the Worker tests.
 *
 * Definitions:
 * - Footprint area is the area of the union of the plan footprints (the x/z
 *   extent of each object's rotated box) of structural primitives. Openings sit
 *   inside walls and figures are scale references, so neither adds area.
 * - Tallest point is the highest top of any object's box, in metres above floor.
 * - Element count is the number of objects in the scene.
 * - Grid snap rounds to a step (default 0.1 m); edge snap pulls a value onto
 *   the nearest edge of another primitive within a tolerance (default 0.2 m).
 */
import { objectBox, type SceneObject } from "./scene";

export const GRID_SNAP = 0.1;
export const EDGE_SNAP_TOLERANCE = 0.2;
const NO_AREA = new Set(["opening", "figure"]);

type Placed = Pick<SceneObject, "kind" | "position" | "size" | "rotation">;

export function footprintArea(objects: Placed[]): number {
  const rects = objects
    .filter((o) => !NO_AREA.has(o.kind))
    .map((o) => {
      const b = objectBox(o);
      return { x0: b.min.x, x1: b.max.x, z0: b.min.z, z1: b.max.z };
    })
    .filter((r) => r.x1 > r.x0 && r.z1 > r.z0);
  if (!rects.length) return 0;
  // Coordinate compression: exact union area for axis-aligned rectangles.
  const xs = Array.from(new Set(rects.flatMap((r) => [r.x0, r.x1]))).sort(
    (a, b) => a - b,
  );
  let area = 0;
  for (let i = 0; i < xs.length - 1; i++) {
    const a = xs[i],
      b = xs[i + 1];
    const spans = rects
      .filter((r) => r.x0 <= a && r.x1 >= b)
      .map((r) => [r.z0, r.z1] as const)
      .sort((p, q) => p[0] - q[0]);
    let covered = 0,
      start = -Infinity,
      end = -Infinity;
    for (const [z0, z1] of spans) {
      if (z0 > end) {
        covered += end - start > 0 ? end - start : 0;
        start = z0;
        end = z1;
      } else end = Math.max(end, z1);
    }
    covered += end - start > 0 ? end - start : 0;
    area += covered * (b - a);
  }
  return area;
}

export function tallestPoint(objects: Placed[]): number {
  return objects.reduce((top, o) => Math.max(top, objectBox(o).max.y), 0);
}

export function elementCount(objects: unknown[]): number {
  return objects.length;
}

export function gridSnap(value: number, step = GRID_SNAP): number {
  const snapped = Math.round(value / step) * step;
  // Trim floating error so 0.30000000000000004 reads back as 0.3.
  return Number(snapped.toFixed(6));
}

/** Plan edges (x and z lines) of every object except `excludeId`. */
export function planEdges(objects: (Placed & { id: string })[], excludeId?: string) {
  const x: number[] = [],
    z: number[] = [];
  for (const o of objects) {
    if (o.id === excludeId) continue;
    const b = objectBox(o);
    x.push(b.min.x, b.max.x);
    z.push(b.min.z, b.max.z);
  }
  return { x, z };
}

export function edgeSnap(
  value: number,
  edges: number[],
  tolerance = EDGE_SNAP_TOLERANCE,
): { value: number; snapped: boolean } {
  let best: number | null = null;
  for (const edge of edges)
    if (
      Math.abs(edge - value) <= tolerance &&
      (best === null || Math.abs(edge - value) < Math.abs(best - value))
    )
      best = edge;
  return best === null ? { value, snapped: false } : { value: best, snapped: true };
}

/** Edge snap first, then the grid; reports which one applied. */
export function snapCoordinate(
  value: number,
  edges: number[],
  step = GRID_SNAP,
  tolerance = EDGE_SNAP_TOLERANCE,
): { value: number; snap: "edge" | "grid" } {
  const edge = edgeSnap(value, edges, tolerance);
  return edge.snapped
    ? { value: edge.value, snap: "edge" }
    : { value: gridSnap(value, step), snap: "grid" };
}

/** Default size and params for a primitive drawn with a w × d footprint. */
export function primitiveDefaults(
  kind: string,
  width: number,
  depth: number,
): { size: { width: number; depth: number; height: number }; params: Record<string, number> } {
  switch (kind) {
    case "wall":
      return { size: { width, depth, height: 3 }, params: {} };
    case "platform":
      return { size: { width, depth, height: 1 }, params: { deckThickness: 0.1 } };
    case "stair": {
      // 0.175 m risers and a going that fits the drawn depth.
      const height = 1,
        riser = 0.175,
        steps = Math.max(1, Math.round(height / riser));
      return {
        size: { width, depth, height },
        params: { riser, going: Math.min(2, Number((depth / steps).toFixed(3))) },
      };
    }
    case "ramp":
      return { size: { width, depth, height: 0.5 }, params: {} };
    case "opening":
      return { size: { width, depth, height: 2.1 }, params: {} };
    case "column":
      return { size: { width, depth, height: 3 }, params: {} };
    case "volume":
      return { size: { width, depth, height: 3 }, params: {} };
    case "figure":
      return { size: { width: 0.5, depth: 0.3, height: 1.75 }, params: {} };
    default:
      return { size: { width, depth, height: 1 }, params: {} };
  }
}

/** The group a primitive kind belongs to in the outliner. */
export function primitiveGroup(kind: string) {
  return kind === "figure" ? ("people" as const) : ("set" as const);
}
