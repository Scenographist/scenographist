/**
 * Exact shapes for production equipment and scenery (#1157), as closed
 * triangle meshes in metres: base at y = 0, centred on x and z, front at +Z.
 * Everything is worked out from the recipe. No third-party model is used.
 */
import { z } from 'zod';
import { trussTubes, tubeRadius } from '../equipment/truss';

type V3 = [number, number, number];
const metres = z.number().finite().min(.001).max(100);
const count = (most: number) => z.number().int().min(1).max(most);
/** Fields each shape adds to a recipe's width, height and depth. */
export const productionShapes = {
  truss: { form: z.enum(['straight', 'tower', 'corner']), section: z.enum(['square', 'triangle', 'flat']) },
  /** Along x. Height and depth are both the diameter. */
  pipe: {},
  /** A cloth with even folds; its depth is from the front of one fold to the back of the next. */
  drape: { folds: count(200), thickness: metres },
  /** A cloth whose two ends curve forward through the whole depth. */
  cyclorama: { thickness: metres },
  deck: { topThickness: metres, legSize: metres },
  /** Row 1 is lowest, at −z. Seats face −z. Height is overall. */
  seating: { rows: count(60), seatsPerRow: count(120), rise: z.number().finite().min(0).max(5) },
  led_panels: { columns: count(200), rows: count(200) },
  /** Part of an upright cylinder facing its centre. Width and height are of the picture face; depth is the thickness behind it. */
  curved_screen: { arc: z.number().finite().min(1).max(360) },
} as const;
export type ProductionKind = keyof typeof productionShapes;
type Common = { width: number; height: number; depth: number };
type Fields<K extends ProductionKind> = z.infer<z.ZodObject<(typeof productionShapes)[K]>>;
export type ProductionRecipe = { [K in ProductionKind]: Common & Fields<K> & { kind: K } }[ProductionKind];
export const isProductionKind = (kind: string): kind is ProductionKind => Object.prototype.hasOwnProperty.call(productionShapes, kind);

const rad = (degrees: number) => (degrees * Math.PI) / 180;
export const curveRadius = (width: number, arc: number) => width / 2 / (arc >= 180 ? 1 : Math.sin(rad(arc / 2)));
const chairHeight = (r: Extract<ProductionRecipe, { kind: 'seating' }>) => r.height - (r.rows - 1) * r.rise;
/** Why the measurements cannot be built, or null. */
export function productionProblem(r: ProductionRecipe): string | null {
  switch (r.kind) {
    case 'pipe': return Math.abs(r.height - r.depth) > 1e-9 ? 'The height and depth of a pipe are both its diameter' : null;
    case 'drape': {
      const swing = (r.depth - r.thickness) / 2, wave = (2 * Math.PI * r.folds) / r.width;
      if (swing <= 0) return 'The depth of a drape must be more than its cloth thickness';
      return swing * wave * wave * r.thickness / 2 >= 1 ? 'The folds are too tight for this cloth. Use fewer folds or thinner cloth' : null;
    }
    case 'cyclorama':
      if (r.depth <= 2 * r.thickness) return 'The depth of a cyclorama must be more than twice its cloth thickness';
      return r.width < 2 * r.depth ? 'A cyclorama must be at least twice as wide as it is deep' : null;
    case 'deck':
      if (r.height <= r.topThickness) return 'A deck must be higher than its top is thick';
      return Math.min(r.width, r.depth) < 2 * r.legSize ? 'The deck is too small for its legs' : null;
    case 'seating': return chairHeight(r) < .5 || chairHeight(r) > 1.5 ? 'The height must leave 0.5 to 1.5 m for the seats on the back row' : null;
    case 'curved_screen': return null;
    default: return null;
  }
}

const TUBE_SIDES = 12, PIPE_SIDES = 24, STEPS_PER_FOLD = 12;
const curveSteps = (arc: number) => Math.max(8, Math.ceil(arc / 3));
const tubeTriangles = (sides: number) => 4 * sides - 4, sheetTriangles = (steps: number) => 8 * steps + 4;
const trussOf = (r: Extract<ProductionRecipe, { kind: 'truss' }>) => trussTubes(r, { type: r.form, section: r.section });
/** What the mesh will hold, without building it. */
export function productionTriangles(r: ProductionRecipe): number {
  switch (r.kind) {
    case 'truss': return trussOf(r).length * tubeTriangles(TUBE_SIDES);
    case 'pipe': return tubeTriangles(PIPE_SIDES);
    case 'drape': return sheetTriangles(r.folds * STEPS_PER_FOLD);
    case 'cyclorama': return sheetTriangles(33);
    case 'deck': return 60;
    case 'seating': return 12 * (2 * r.rows * r.seatsPerRow + (r.rise ? r.rows - 1 : 0));
    case 'led_panels': return 12 * r.columns * r.rows;
    case 'curved_screen': return sheetTriangles(curveSteps(r.arc));
  }
}
/** Most triangles the shapes of one composition may add up to. One shape of this size needs about 48 MB while it is built, and a Worker has 128 MB in all. */
export const MOST_TRIANGLES = 200_000;

export interface ProductionMesh { positions: number[]; normals: number[]; uvs: number[]; indices: number[] }
class Builder implements ProductionMesh {
  positions: number[] = []; normals: number[] = []; uvs: number[] = []; indices: number[] = [];
  /** A flat convex outline, counter-clockwise from outside. `n` is one normal, or one a corner. */
  face(corners: V3[], n: V3 | V3[], uv: [number, number][]) {
    const at = this.positions.length / 3;
    corners.forEach((c, i) => { this.positions.push(...c); this.normals.push(...((Array.isArray(n[0]) ? n[i] : n) as V3)); this.uvs.push(...uv[i]); });
    for (let i = 1; i < corners.length - 1; i++) this.indices.push(at, at + i, at + i + 1);
  }
  box([cx, cy, cz]: V3, [w, h, d]: V3) {
    const x = w / 2, y = h / 2, z = d / 2, p = (a: number, b: number, c: number): V3 => [cx + a * x, cy + b * y, cz + c * z], uv: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    this.face([p(1, -1, 1), p(1, -1, -1), p(1, 1, -1), p(1, 1, 1)], [1, 0, 0], uv);
    this.face([p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1)], [-1, 0, 0], uv);
    this.face([p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), p(-1, 1, -1)], [0, 1, 0], uv);
    this.face([p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1)], [0, -1, 0], uv);
    this.face([p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1)], [0, 0, 1], uv);
    this.face([p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1)], [0, 0, -1], uv);
  }
  tube(a: V3, b: V3, radius: number, sides: number) {
    const dot = (p: V3, q: V3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2], cross = (p: V3, q: V3): V3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    const run = b.map((v, i) => v - a[i]) as V3, far = Math.hypot(...run), t = run.map((v) => v / far) as V3;
    const ref: V3 = Math.abs(t[1]) > .9 ? [1, 0, 0] : [0, 1, 0], k = dot(ref, t), flat = ref.map((v, i) => v - k * t[i]) as V3, long = Math.hypot(...flat);
    const u = flat.map((v) => v / long) as V3, v = cross(t, u);
    const out = Array.from({ length: sides + 1 }, (_, i): V3 => { const q = (2 * Math.PI * (i % sides)) / sides, c = Math.cos(q), s = Math.sin(q); return [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s]; });
    const at = (end: V3, n: V3) => end.map((e, i) => e + n[i] * radius) as V3;
    for (let i = 0; i < sides; i++) this.face([at(a, out[i]), at(a, out[i + 1]), at(b, out[i + 1]), at(b, out[i])], [out[i], out[i + 1], out[i + 1], out[i]], [[i / sides, 0], [(i + 1) / sides, 0], [(i + 1) / sides, 1], [i / sides, 1]]);
    const ring = out.slice(0, sides), disc = (n: V3[]) => n.map((q): [number, number] => [.5 + dot(q, u) / 2, .5 + dot(q, v) / 2]);
    this.face(ring.map((n) => at(b, n)), t, disc(ring));
    const back = [...ring].reverse();
    this.face(back.map((n) => at(a, n)), t.map((q) => -q) as V3, disc(back));
  }
  /** An upright sheet following a plan line that runs left to right as seen from its front. */
  sheet(line: { x: number; z: number; nx: number; nz: number }[], front: number, back: number, height: number) {
    const n = line.length - 1, put = (i: number, by: number, y: number): V3 => [line[i].x + line[i].nx * by, y, line[i].z + line[i].nz * by];
    const normal = (i: number, sign: number): V3 => [line[i].nx * sign, 0, line[i].nz * sign];
    for (let i = 0; i < n; i++) {
      const a = i / n, b = (i + 1) / n, j = i + 1;
      this.face([put(i, front, 0), put(j, front, 0), put(j, front, height), put(i, front, height)], [normal(i, 1), normal(j, 1), normal(j, 1), normal(i, 1)], [[a, 0], [b, 0], [b, 1], [a, 1]]);
      this.face([put(j, back, 0), put(i, back, 0), put(i, back, height), put(j, back, height)], [normal(j, -1), normal(i, -1), normal(i, -1), normal(j, -1)], [[1 - b, 0], [1 - a, 0], [1 - a, 1], [1 - b, 1]]);
      this.face([put(i, front, height), put(j, front, height), put(j, back, height), put(i, back, height)], [0, 1, 0], [[a, 0], [b, 0], [b, 1], [a, 1]]);
      this.face([put(i, back, 0), put(j, back, 0), put(j, front, 0), put(i, front, 0)], [0, -1, 0], [[a, 0], [b, 0], [b, 1], [a, 1]]);
    }
    const uv: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]], s = line[0], e = line[n];
    this.face([put(0, back, 0), put(0, front, 0), put(0, front, height), put(0, back, height)], [-s.nz, 0, s.nx], uv);
    this.face([put(n, front, 0), put(n, back, 0), put(n, back, height), put(n, front, height)], [e.nz, 0, -e.nx], uv);
  }
}

/** Plan line of the picture face, centred front to back. */
function curveLine(width: number, arc: number) {
  const r = curveRadius(width, arc), half = rad(arc / 2), near = -r, far = arc >= 360 ? r : -r * Math.cos(half), n = curveSteps(arc);
  return Array.from({ length: n + 1 }, (_, i) => { const t = -half + (2 * half * i) / n; return { x: r * Math.sin(t), z: -r * Math.cos(t) - (near + far) / 2, nx: -Math.sin(t), nz: Math.cos(t) }; });
}
function cycloramaLine({ width: w, depth: d, thickness: t }: Extract<ProductionRecipe, { kind: 'cyclorama' }>) {
  // Quarter circles that end square to the audience, joined by a straight run.
  const r = d - t / 2, x = w / 2 - t / 2 - r, z = d / 2, side = (sign: number, i: number) => { const q = (Math.PI / 2) * (i / 16); return { x: sign * (x + r * Math.cos(q)), z: z - r * Math.sin(q), nx: -sign * Math.cos(q), nz: Math.sin(q) }; };
  const left = Array.from({ length: 17 }, (_, i) => side(-1, i)), right = Array.from({ length: 17 }, (_, i) => side(1, 16 - i));
  return [...left, ...right];
}
function drapeLine({ width: w, depth: d, thickness: t, folds }: Extract<ProductionRecipe, { kind: 'drape' }>) {
  const swing = (d - t) / 2, k = (2 * Math.PI * folds) / w, n = folds * STEPS_PER_FOLD;
  return Array.from({ length: n + 1 }, (_, i) => { const x = (i / n) * w, slope = -swing * k * Math.sin((2 * Math.PI * (i % STEPS_PER_FOLD)) / STEPS_PER_FOLD), long = Math.hypot(1, slope);
    return { x: x - w / 2, z: swing * Math.cos((2 * Math.PI * (i % STEPS_PER_FOLD)) / STEPS_PER_FOLD), nx: -slope / long, nz: 1 / long }; });
}
/** The parts of a shape, which never depend on its measurements beyond whether a tier exists. */
export function productionParts(r: ProductionRecipe): string[] {
  switch (r.kind) {
    case 'truss': return ['tubes'];
    case 'pipe': return ['pipe'];
    case 'deck': return ['top', 'legs'];
    case 'seating': return r.rows > 1 && r.rise > 0 ? ['seats', 'tiers'] : ['seats'];
    case 'led_panels': return ['cabinets'];
    case 'curved_screen': return ['screen'];
    default: return ['cloth'];
  }
}
/** Seat pad width, back thickness and pad height, in metres. Planning shapes, not a seat product. */
const SEAT = { across: .8, along: .5, back: .05, pad: .45 };
export function productionMeshes(r: ProductionRecipe): { part: string; mesh: ProductionMesh }[] {
  const parts = productionParts(r), built = parts.map(() => new Builder()), [a, b] = built, { width: w, height: h, depth: d } = r;
  switch (r.kind) {
    case 'truss': { const radius = tubeRadius(r); for (const [p, q] of trussOf(r)) a.tube([p.x, p.y + h / 2, p.z], [q.x, q.y + h / 2, q.z], radius, TUBE_SIDES); break; }
    case 'pipe': a.tube([-w / 2, h / 2, 0], [w / 2, h / 2, 0], h / 2, PIPE_SIDES); break;
    case 'drape': a.sheet(drapeLine(r), r.thickness / 2, -r.thickness / 2, h); break;
    case 'cyclorama': a.sheet(cycloramaLine(r), r.thickness / 2, -r.thickness / 2, h); break;
    case 'curved_screen': a.sheet(curveLine(w, r.arc), 0, -d, h); break;
    case 'deck': {
      a.box([0, h - r.topThickness / 2, 0], [w, r.topThickness, d]);
      const leg = h - r.topThickness, s = r.legSize;
      for (const x of [-1, 1]) for (const z of [-1, 1]) b.box([x * (w - s) / 2, leg / 2, z * (d - s) / 2], [s, leg, s]);
      break;
    }
    case 'led_panels':
      for (let i = 0; i < r.columns; i++) for (let j = 0; j < r.rows; j++) a.box([((i + .5) / r.columns - .5) * w, ((j + .5) / r.rows) * h, 0], [w / r.columns, h / r.rows, d]);
      break;
    case 'seating': {
      const across = w / r.seatsPerRow, along = d / r.rows, chair = chairHeight(r), pad = Math.min(SEAT.pad, chair * .6), deep = along * SEAT.along;
      for (let row = 0; row < r.rows; row++) {
        const floor = row * r.rise, z = ((row + .5) / r.rows - .5) * d;
        if (floor) b.box([0, floor / 2, z], [w, floor, along]);
        for (let s = 0; s < r.seatsPerRow; s++) {
          const x = ((s + .5) / r.seatsPerRow - .5) * w;
          a.box([x, floor + pad / 2, z], [across * SEAT.across, pad, deep]);
          a.box([x, floor + (pad + chair) / 2, z + (deep - Math.min(SEAT.back, deep)) / 2], [across * SEAT.across, chair - pad, Math.min(SEAT.back, deep)]);
        }
      }
    }
  }
  return parts.map((part, i) => ({ part, mesh: built[i] }));
}
export function meshBounds({ positions }: Pick<ProductionMesh, 'positions'>) {
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => { const k = i % 3; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; });
  return { min, max };
}
/** Signed volume of a closed mesh. Where tubes cross it counts both. */
export function meshVolume({ positions: p, indices }: ProductionMesh) {
  let sum = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    sum += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return sum / 6;
}
/** Plain boxes for walking around the shape. A truss is one block, a row of seats is one block, and a curve is short flat pieces. `yaw` is in degrees. */
export function productionBlocks(r: ProductionRecipe): { center: V3; size: V3; yaw: number }[] {
  const { width: w, height: h, depth: d } = r, block = (center: V3, size: V3, yaw = 0) => ({ center, size, yaw });
  if (r.kind === 'deck') {
    const leg = h - r.topThickness, s = r.legSize;
    return [block([0, h - r.topThickness / 2, 0], [w, r.topThickness, d]), ...[-1, 1].flatMap((x) => [-1, 1].map((z) => block([x * (w - s) / 2, leg / 2, z * (d - s) / 2], [s, leg, s])))];
  }
  if (r.kind === 'seating') return Array.from({ length: r.rows }, (_, i) => {
    const along = d / r.rows, z = ((i + .5) / r.rows - .5) * d, floor = i * r.rise;
    return [...(floor ? [block([0, floor / 2, z], [w, floor, along])] : []), block([0, floor + chairHeight(r) / 2, z], [w, chairHeight(r), along * SEAT.along])];
  }).flat();
  if (r.kind === 'curved_screen' || r.kind === 'cyclorama') {
    const line = r.kind === 'cyclorama' ? cycloramaLine(r) : curveLine(w, r.arc), thick = r.kind === 'cyclorama' ? r.thickness : d, middle = r.kind === 'cyclorama' ? 0 : -d / 2;
    return line.slice(1).flatMap((q, i) => {
      const p = line[i], dx = q.x - p.x, dz = q.z - p.z, long = Math.hypot(dx, dz), nx = (p.nx + q.nx) / 2, nz = (p.nz + q.nz) / 2;
      // Long enough on the outside of the bend that no gap opens between two pieces.
      return long < 1e-9 ? [] : [block([(p.x + q.x) / 2 + nx * middle, h / 2, (p.z + q.z) / 2 + nz * middle], [long + thick * Math.hypot(q.nx - p.nx, q.nz - p.nz), h, thick], (-Math.atan2(dz, dx) * 180) / Math.PI)];
    });
  }
  return [block([0, h / 2, 0], [w, h, d])];
}
